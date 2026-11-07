# Agent runtime review — November 7, 2026

## Verdict

Zelio has a solid first agent runner. It uses Pi's supported RPC mode, gives ticket work a dedicated Git worktree, bounds prepared context, keeps sessions across restarts, and records tool activity. The design is simple and understandable. There is no single industry standard; current agent guidance stresses clear tool boundaries, layered safeguards, evaluation, and human handoff.

The largest gaps are permission enforcement and fidelity to a person's interactive Pi setup. These are review findings, not implementation scope for the runtime slice.

## What works well

- The planner, developer, reviewer, and scout have separate prompts and jobs. The planner and scout use read/search-oriented tools; ticket work stays in one worktree.
- Ticket runs use Pi RPC, explicit built-in tools, bounded repository context, restart recovery, and a capped retry path.
- The event trace is bounded and keeps failed tool output as evidence instead of retaining every successful output.
- The recent developer-runtime test checks the exact Pi `--tools` argument, a real temporary Git HEAD and branch, bounded context, and phase classification.

Pi documents RPC as a fit for IDEs and custom clients. Zelio follows its JSONL framing and waits for `agent_settled`. Pi recommends its typed `RpcClient` for TypeScript subprocess clients; keeping the custom client is reasonable if its wire behavior stays covered by contract tests. See [Pi CLI integration](https://pi.dev/docs/latest/cli-integration) and [Pi RPC](https://pi.dev/docs/latest/rpc).

## Main gaps

### 1. Role prompts do not set role permissions

`PiRpcRuntime` always grants `read,bash,edit,write,grep,find,ls`. This includes reviewer and assistant runs. The reviewer prompt says read-only, but Pi still receives write tools. Removing `edit` and `write` alone would not make it read-only because `bash` can write files.

Pass a capability set per run profile. For strong read-only behavior, avoid unrestricted shell access or place the process in an OS-level boundary. See `src/run/pi-rpc.ts`, `src/run/profiles.ts`, and `src/run/prompt.ts`.

### 2. A worktree is not a sandbox

Pi runs as the board's OS user. `bash` can access paths outside the ticket worktree, and the child inherits `process.env` before Zelio adds ticket variables. A prompt rule cannot enforce filesystem or credential boundaries.

Offer an isolated mode for unattended work. Limit mounted paths, credentials, and network access. Keep a clearly named trusted-local mode for people who want their normal machine environment. Pi explicitly warns that its working directory does not restrict filesystem access. See [Pi's security guide](https://pi.dev/docs/latest/security).

### 3. Runs are not the person's full Pi session

Ticket runs disable MCP, extensions, skills, and prompt templates. They use an explicit built-in tool list, and the developer profile defaults to low thinking. This is predictable, but it leaves out parts of a person's customized Pi setup. Pi context files still load; Zelio also injects repository `AGENTS.md` and `CLAUDE.md`, so root instructions may be duplicated in ticket worktrees.

Make compatibility explicit. Let people select trusted Pi resources per profile instead of silently inheriting every project extension. Add an “Open in Pi” action that starts interactive Pi in the same worktree with the stored session ID and session directory. The database already stores those IDs, but the UI has no visible handoff. See `src/run/manager.ts` and [Pi configuration](https://pi.dev/docs/latest/configuration).

### 4. RPC command responses are ignored

The client handles tool and message events, then waits for `agent_settled`. It does not inspect `response` records for prompt errors or dispositions. Pi documents that a prompt response with disposition `handled` means no run started. Handle prompt responses and fail fast on errors; otherwise some invalid or non-starting prompts can wait for the full timeout. See `src/run/pi-rpc.ts` and [Pi's RPC lifecycle](https://pi.dev/docs/latest/rpc).

### 5. Behavior and phase visibility need evidence

The runtime test checks prompt phrases and argument wiring, not whether a model batches reads, avoids wasteful rereads, validates changes, or asks when blocked. Add a small opt-in task evaluation set before tuning these instructions. The `executionPhase` field is sent in run status but is not rendered by the web UI; show it if people need to see inspect, implement, validate, and finish. See `test/developer-runtime.test.ts` and `src/web/components/run-activity.tsx`.

## Suggested order

1. Define per-profile capabilities and choose the default isolation level.
2. Handle RPC responses and errors; add tests for started, handled, and failed prompts.
3. Add same-session Pi handoff and a clear choice for trusted Pi resources.
4. Evaluate prompt behavior on representative tickets; expose phases only if they help users.

These recommendations follow Pi's guidance on explicit CLI resources and isolation, plus common agent guidance on tool risk, safeguards, evaluation, and human intervention. See [OpenAI's agent guide](https://openai.com/business/guides-and-resources/a-practical-guide-to-building-ai-agents/) and [Anthropic's agent patterns](https://www.anthropic.com/research/building-effective-agents).
