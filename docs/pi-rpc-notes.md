# pi over RPC — what the spike found

Notes from the M0 spike (`spike/pi-rpc-smoke.mjs`). The script is throwaway; this page is the part that survives, and it's what `AgentRuntime` gets built from.

**Verified locally:** pi 1.3.0, provider `deepseek`, model `deepseek-flash`, Node 26.7.0.

| Question                              | Answer                                                       |
| ------------------------------------- | ------------------------------------------------------------ |
| Can we drive pi as a subprocess?      | Yes — `pi --mode rpc`, JSONL in, JSONL out                   |
| Does it produce a diff we can review? | Yes — a one-turn edit task, clean `git diff` in the worktree |
| How long did one small edit take?     | 6.7s wall clock, 4 tool calls, 5 turns                       |
| Does the diff appear in the stream?   | **No.** We compute it from git in the worktree.              |
| Can the agent set ticket status?      | **No.** Not through events. It needs the CLI contract (M4).  |

Both "no" rows are the important ones: they confirm the design in `PLAN.md` rather than contradict it.

## Lifecycle

```
prompt ──▶ response{disposition:"started"}
              │
              ├─ agent_start
              ├─ turn_start ─ message_start ─ message_update* ─ message_end ─ turn_end
              │                 (text_delta, toolcall_end)      (tool_execution_*)
              ├─ … more turns …
              ├─ agent_end{willRetry}
              └─ agent_settled{aborted}
```

- Send `{"id":"prompt-1","type":"prompt","message":"..."}` on stdin.
- The response only means the prompt was **accepted**. Nothing has run yet.
- `agent_end` is not the end. Retries, compaction recovery and queued messages can still follow.
- **`agent_settled` is the only reliable "done".** Treat everything before it as in-flight.

## Gotchas worth not rediscovering

1. **The child never exits on its own.** After `agent_settled`, pi sits waiting for more commands. Close stdin (`child.stdin.end()`) to shut it down. The first spike run hung for the full 180s timeout because of this, and looked like a stalled agent.
2. **Split stdout on LF only.** Node's `readline` also splits on `U+2028`/`U+2029`, which are legal inside JSON strings, so it corrupts long messages. Use a string buffer or byte decoder and `indexOf("\n")`.
3. **`message_update` is delta-only.** Text lives in `record.assistantMessageEvent.delta`. Only `text_end` / `toolcall_end` carry authoritative content, and `message_end.message` is the real final message. Buffer deltas for the live view, then replace on the end record.
4. **`tool_execution_start.args` is already parsed.** That's what lets the timeline say "editing `src/math.js`" the moment it starts, instead of waiting for the turn to finish.
5. **`usage` on `message_update` is cumulative per response**, and can stay zero until completion depending on the provider. Don't sum deltas.
6. **No tool approval prompts in RPC mode.** Tools just ran. See the security note below.

## What the event stream gives us

Measured on that single 6.7s task:

| Event                   | Count | Use in the timeline                    |
| ----------------------- | ----- | -------------------------------------- |
| `message_update`        | 315   | streaming text; throttle before render |
| `message_start`/`_end`  | 10    | message boundaries, final content      |
| `turn_start`/`turn_end` | 4     | turn grouping                          |
| `tool_execution_start`  | 4     | "running `bash`…" ← the useful one     |
| `tool_execution_update` | 3     | partial tool output, e.g. bash stdout  |
| `tool_execution_end`    | 4     | duration, `isError`                    |
| `agent_settled`         | 1     | lifecycle                              |

315 deltas for one turn is the reason the UI needs to coalesce frames rather than append per record.

## Consequences for `AgentRuntime`

- **Interface shape:** `spawn(cwd, prompt) → AsyncIterable<Event>` plus `abort()`. The event union we need is small: `text`, `tool_start`, `tool_end`, `usage`, `settled`.
- **The diff is ours to produce.** After `agent_settled`, run `git status --porcelain` and `git diff` in the worktree. Store both on the ticket. This is also what makes the Review screen harness-agnostic — ACP agents will need the same treatment.
- **Status changes can't ride the event stream.** Two options later, and the plan picks the CLI: a `zelio ticket` subcommand the agent calls. Nothing in this protocol hooks "the agent thinks it's done" to "the ticket moves".
- **Shutdown discipline.** `abort` → SIGTERM, wait, then SIGKILL. Closing stdin is the orderly path, not a fallback.
- **Security.** RPC mode ran tools with no approval step. The spawn is a shell with repo write access, so the loopback token and Origin check in M1 aren't optional garnish — they're the only thing between a web page and `bash`.

## Notes for later

- `--no-session` was used here so runs leave nothing behind. Zelio wants sessions kept per ticket so Send back can resume "same worktree, same session" — that means a stable `--session-id` per ticket.
- Model selection is per spawn (`--provider`, `--model`), which maps cleanly onto a ticket's profile.
- `pi --list-models` exists, so the profile picker can be populated from the harness instead of hardcoded.
