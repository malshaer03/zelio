# Zelio — development plan

How we get from an empty repo to something Mo actually uses every day. Written to be argued with, not followed blindly.

Status: proposal.
Last updated: 2026-10-31.

---

## 1. What "done" means for the MVP

This is the bar. Anything not needed to hit it is out.

> Mo runs `npx zelio` in a real repo, has **two tickets in flight at once**, reviews both as diffs, merges one and sends the other back — and never opens a terminal to talk to the agent for a full working day.

Four things must be true:

1. **Two agents run in parallel without stepping on each other.** Worktrees, not luck.
2. **Ticket status is owned by the agent, not the UI.** If the board can be wrong, the product is dead.
3. **Review is a diff, not a transcript.** One screen, approve or send back.
4. **Nothing lands on `main` without Mo.** No exceptions, no autopilot.

### Non-goals for the MVP

Cut now, revisit later. Each one costs weeks.

- Orchestrator / autopilot / plan artifacts
- Any harness other than pi
- Multiple profiles beyond one usable `developer`
- Notifications beyond a browser notification
- Billing, licensing, login
- Hosted anything
- Windows support
- Free-form chat threads

---

## 2. The riskiest assumptions

Order the work so the things most likely to kill the product get tested first. If one of these fails, stop and rethink — don't build around it.

| #   | Assumption                                                              | Tested in | If it fails                                     |
| --- | ----------------------------------------------------------------------- | --------- | ----------------------------------------------- |
| R1  | We can drive pi programmatically and get a usable diff back             | **M0**    | Everything else is hypothetical. Fall back to ACP or a different harness before building UI. |
| R2  | An agent will reliably update its own ticket status without nudging     | **M4**    | The core thesis ("status can't lie") is wrong. Pivot to human-set status or drop the product. |
| R3  | A local server can be locked down enough to be trusted with repo writes | **M1**    | Ship as a CLI-only TUI instead of a web board.   |
| R4  | The board beats chat for Mo over two weeks                              | **M8**    | Kill it. The kill criteria already exist.       |

R1 is why M0 exists: one week of UI work before a harness spike is a week of throwing it away.

---

## 3. Milestones

Each milestone is one PR. Each PR merges only with Mo's explicit approval. Estimates are relative size, not promises.

### M0 — Harness spike (throwaway) · ~1 session

The only milestone allowed to produce code we delete.

- Script that spawns `pi --mode rpc`, sends one prompt, and reads the JSONL event stream
- Run it in a throwaway git worktree inside a scratch repo
- Capture the resulting diff and print it
- Write down, in this file, the exact event shapes we get: message deltas, tool calls, usage, end-of-turn

**Exit:** a terminal transcript showing a prompt going in, events streaming out, and a unified diff at the end.
**Deleted after:** yes. Only the notes survive, folded into `AgentRuntime`.

### M1 — Skeleton that boots · ~2 sessions

The shell: a CLI, a guarded local server, a schema, an empty board.

- `src/cli.ts` — `zelio` boots the server, prints a URL with a one-time token, opens the browser
- `src/server/` — Hono on `127.0.0.1`, random port, per-launch token required on every request
- Origin/Host check so no random web page can drive the API
- SQLite in `.zelio/zelio.db` (gitignored), migration runner, `tickets` table
- `src/web/` — React, four columns render from the API, no interactions yet

**Exit:** `pnpm dev` opens a board that shows an empty board. A request without the token gets 401, and a request with a foreign Origin gets rejected.
**Deliberately missing:** any way to create a ticket.

### M2 — Capture and promote · ~2 sessions

Wishes in, tickets out.

- Wish: free-form text, one field, zero friction
- Promote: wish → ticket with the full schema (goal, out of scope, acceptance criteria, likely files, profile, dependencies)
- Ticket validation — an agent can't be handed a ticket with no acceptance criteria
- Board shows wishes in a separate lane above the columns

**Exit:** paste a wish, promote it, see a well-formed ticket. Try to promote with empty acceptance criteria and get refused.
**Deliberately missing:** profiles, running anything.

### M3 — Profiles and assign · ~2 sessions

Who does the work, decided before it starts.

- `profiles` table: name, harness, model, system prompt, tool scope, `touches_repo`
- One seeded `developer` profile on pi
- Assign from a dropdown; `assign ≠ run` — nothing spawns
- Unassigned tickets can't be started

**Exit:** assign a ticket, close the app, reopen, assignment is still there and nothing ran.
**Deliberately missing:** concurrency caps (only one runnable thing exists).

### M4 — Run, and status owned by the agent · ~3 sessions

The bet the product rests on. Budget extra here.

- Worktree per ticket under `.zelio/worktrees/T-12`, branch `zelio/T-12`
- `AgentRuntime` interface + `pi-rpc` implementation, built from the M0 notes
- Start moves the card to In Progress and locks it (comment/cancel only, no drag)
- Events stream into the ticket timeline
- Status changes arrive **through an interface the agent calls**, not by us inferring from output — the agent must be able to say "I'm in review" on its own

**Exit (R2 test):** run three real tickets on a scratch repo and count how often the agent's self-reported status matches reality. If it drifts more than once in three, stop and rethink the thesis before building Review.
**Deliberately missing:** diff review, merging, blocked notifications.

### M5 — Typed comments · ~2 sessions

The agent → board channel, harness-agnostic.

- `zelio ticket comment T-12 --type blocker --text "..."` as a CLI subcommand inside the worktree
- Per-ticket token in the agent's env so a ticket can only comment on itself
- Three types only: `decision`, `blocker`, `done`. No free-form thread.
- Timeline renders them differently — a blocker looks like a blocker

**Exit:** the agent leaves a comment mid-run and it appears on the card within a second, attributed to the right ticket.
**Why a CLI and not prompt parsing:** output formats change; a CLI contract doesn't. It also works for Claude Code and Gemini later for free.

### M6 — Review, approve, send back · ~3 sessions

The payoff. This is the screen that replaces chat.

- Agent moves its own card to Review and the diff is attached on arrival
- Diff view: files changed, hunks, obvious noise collapsed
- **Approve** → merge `zelio/T-12` into the base branch, remove the worktree, card to Done
- **Send back** → note goes to the agent, same worktree, same session. No restart.
- Cancel mid-run kills the process and marks the ticket cancelled; worktree is kept for inspection

**Exit (MVP bar):** two tickets in parallel worktrees, one merged, one sent back and finished on the second attempt, `main` never touched without an explicit click.
**Deliberately missing:** multi-file conflict handling beyond a clear error.

### M7 — Blocked, and the notification · ~1 session

Honest failure beats silence.

- Blocked state requires a reason **and** an unblock condition — the UI refuses a bare "blocked"
- Browser notification on blocked; terminal bell as fallback
- No auto-resume: it stays blocked until Mo acts

**Exit:** kill the network mid-run and confirm the ticket ends up Blocked with a stated reason instead of spinning forever.

### M8 — Two weeks of dogfooding, no code

The real test. Use it on real work daily. Keep a log: every time the board got in the way, and every time Mo dropped to a terminal.

- **Pass:** two weeks of daily use, and the terminal was only opened for things that aren't agent work.
- **Fail:** it gets opened to talk to an agent. The board is decoration; kill or re-scope.

---

## 4. Technical decisions

Settled enough to build on. Revisit only with a reason.

| Topic      | Decision                                                                 | Why                                                                 |
| ---------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Language   | TypeScript, Node 22+                                                      | One language across CLI, server, web.                              |
| CLI        | The product. `npx zelio` is the install story.                             | Web UI is its window, not a separate app.                           |
| Server     | Hono on `127.0.0.1:0` (random port)                                       | Tiny, no build step, easy to embed.                                 |
| Web        | React + Vite, served by the CLI from `dist/web`                          | Keeps a Tauri wrapper possible later without a rewrite.             |
| State      | SQLite in `.zelio/`, per repo                                             | Local-first, survives crashes, no server to lose it.                |
| Realtime   | Server-sent events for the timeline; plain HTTP for mutations           | One direction is all we need; SSE reconnects for free.              |
| Runtime    | `AgentRuntime` interface, `pi-rpc` first, `acp` second                   | Adding a harness should be an adapter, not a refactor.              |
| Isolation  | One git worktree + branch per ticket                                     | Parallel work stays mergeable; a failed attempt doesn't pollute.    |
| Security   | Per-launch token + Origin/Host allowlist, no CORS                        | The API can write files and run commands. Treat it like a shell.    |
| Comments   | CLI subcommand with per-ticket token                                     | Harness-agnostic and auditable.                                     |
| Tests      | Vitest. Integration tests against a real temp git repo, not mocks        | The worktree and merge logic is exactly what mocks get wrong.       |

### Ticket lifecycle

```
wish ─promote→ todo ─assign→ todo(assigned) ─start→ in_progress
                                                      ├→ blocked ─unblock→ in_progress
                                                      ├→ review ─approve→ done
                                                      │         └send back→ in_progress
                                                      └→ cancelled
```

Rules the code enforces, not the docs:

- Only the owning agent (or the user) moves `in_progress` → `review` / `blocked`
- The UI cannot drag a ticket out of `in_progress`
- `blocked` without a reason and an unblock condition is rejected at the API
- `done` is only reachable through a merge

---

## 5. Repo layout

```
src/
  cli.ts              entry, arg parsing, boot
  server/             hono app, auth middleware, routes
  db/                 schema, migrations, queries
  runtime/            AgentRuntime interface
    pi-rpc.ts         MVP
    acp.ts            later
  worktree/           create, remove, merge
  web/                React board
test/
  integration/        real temp repos
docs/
  PLAN.md             this file
```

---

## 6. Working rules

- Branch per milestone: `feat/m1-skeleton`, `fix/…`, `docs/…`
- Conventional commits
- **Nothing merges to `main` without Mo's explicit go-ahead.** Not by the agent, not by a bot, not because it's green.
- Squash-merge, so `main` stays one commit per milestone
- PR body: what changed, what was verified, what's deliberately missing
- README's Roadmap list is the one-line summary; this file is the detail. Tick items here, mirror them there.

---

## 7. Open questions

Not blocking, but they need answers before they become expensive.

1. **Where do the first 20 users come from?** Nothing in this plan helps if nobody hears about it. Answer before M6.
2. **Is one profile enough to be useful?** `developer` alone might feel thin. Watch the dogfood log.
3. **What happens when the agent finishes but the diff is wrong?** Send back is one loop; three loops probably means the ticket was bad. Should the board say that out loud?
4. **Plan file vs. GitHub issues.** Does each milestone become an issue, or does this file stay the source of truth?
