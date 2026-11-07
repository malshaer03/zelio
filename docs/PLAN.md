# Zelio — development plan

How we get from an empty repo to something Mo actually uses every day. Written to be argued with, not followed blindly.

Status: proposal.
Last updated: 2026-11-01.

---

## 1. What V1 is

**You talk to one agent. You agree on what should happen. It writes the tickets and runs them. You look at the board and review the diffs.**

That's it. There is no second manual path, no drag-and-drop, no assign dropdown, no Start button. The orchestrator is the front end, and the board is what it draws and where you review.

Why so narrow: every manual affordance is a thing to build, test and explain. The interesting question isn't whether you can also file a ticket by hand — it's whether this loop beats a chat, and that question gets answered sooner with less surface.

### What "done" means for V1

> Mo describes a goal, agrees on spec with the orchestrator, confirms 3 tickets, watches two run in parallel, handles one `needs_human` blocker, reviews two diffs, merges one and sends one back — and never opens a terminal to talk to an agent for a full working day.

One thing must be true above all: **the board is never wrong about status.** If a card says In Progress and nothing is running, the product is dead.

### The one-line positioning

> You only touch the board when an agent needs a human — to agree a spec, to unblock, or to review.

### Non-goals for V1

- Manual ticket filing (the orchestrator covers it)
- Drag-and-drop, assign dropdowns, Start buttons
- Autopilot without a confirmation step — the modal is mandatory
- Any harness other than pi
- More than two profiles (`developer`, `assistant` is all V1 has)
- Notifications beyond a browser notification
- Billing, licensing, login, hosted anything, Windows
- Free-form chat threads on tickets
- Automatic merging, ever

---

## 2. The flow

```
1. You open the job in the board.
2. You talk to the orchestrator. It reads the repo, asks what it actually needs.
3. Once it has enough, it opens the confirmation modal with one or more specs.
4. You tweak what's wrong, check the ones you want, confirm.
5. They land in Todo. The orchestrator allocates agents and starts them, up to the cap.
6. Cards move themselves: In Progress → Blocked (needs you) → Review.
7. You review the diff. Approve merges. Send back re-prompts the same worktree.
```

Step 4 is the only mandatory human contact in the whole run — apart from blockers and review.

---

## 3. The confirmation modal

**One screen for one ticket and for eight.** Never build two.

- A list of proposed cards, each with goal, out of scope, acceptance criteria, likely files, and the agent it would use.
- Every card has a checkbox. Confirmed cards go to Todo. Unchecked cards are **saved as drafts, not deleted** — "not yet" is not "no".
- Everything is editable in place. Tweak the spec, not the conversation.
- Fields the orchestrator guessed carry a visible flag with one line of what it assumed. Accepted fields turn solid.

### What the checkbox actually means

It is **informed consent to run**. Confirming a ticket means: this spec is right, and this agent may start it. That's why there is no separate Start button — the click happens here, once, with the full spec in front of you.

Which makes the modal's job description strict:

- It must show **which agent, which files, and which worktree** the work would touch.
- Cards that fail the spec gate **cannot be checked**. Ghosted, with the missing field named.
- Cards with flags start **unchecked**. The flags are the reason you have to look, so they decide the default.
- No "check all". The list is short enough to read — bulk confirm is capped at **7**.

### The gate

A card can only be confirmed if the spec is checkable, not merely plausible:

| Field               | Required                                                    |
| ------------------- | ----------------------------------------------------------- |
| Goal                | one sentence, the outcome not the activity                  |
| Out of scope        | at least one thing explicitly excluded                      |
| Acceptance criteria | written as things you can check (a test, a command, a file) |
| Likely files        | best guess, used for conflict badges and the worktree       |

**The orchestrator may not author the acceptance criteria from its own taste.** If the same agent writes the criteria and does the work, both agree with each other and the check is theatre. Derive from the user's words and from repo evidence; anything else is a flag.

### When there's no evidence

Fresh repo, nothing to derive from → it's a decision, not a ticket:

- The orchestrator proposes **2–3 options with real tradeoffs**, never one confident recommendation. On a fresh repo that's preference wearing a lab coat.
- The first ticket is _"choose the auth approach, write it in `docs/DECISIONS.md`"_ — an artifact, not a diff.
- The build is the next ticket.

Fresh repo = least evidence, most freedom, biggest blast radius. Smallest possible first ticket.

### Guards

1. **No focus stealing.** The modal appears because you asked for it, not because an agent finished thinking.
2. **The modal is a view, not a state.** Cards exist in the database before the modal renders and after it closes. Closing it without confirming loses nothing.
3. **More than 2 flags means the ticket is the problem** — rewrite the title instead of answering five questions.

---

## 4. The orchestrator

One conversation, one job: turn a goal into confirmed tickets, then drive them.

**It plans, it schedules, it never merges.**

- **Singleton.** One conversation per board. Never a thread per ticket — a thread per card is a chat app with a kanban sidebar, and the whole point is that the card is the record.
- **Rationale on the card.** Every ticket it creates or splits gets a one-line why ("split from goal X because Y"). The conversation is the means; it is never the record.
- **Read-only on the repo.** No worktree, `touches_repo: false`. It reads code to write specs. If you ask it to implement something, it makes a ticket.
- **It allocates and starts.** On confirm, it picks the agent, starts up to the cap, and queues the rest. A card shows as queued until a slot frees.
- **Conflicts are a badge, not a block.** Overlap from `likely_files` and dependency edges gets a warning ("these two touch `auth.ts`"). Separate worktrees mean overlap only bites at merge, so don't refuse the plan.
- **Kill switch.** Every running card has Cancel. If the orchestrator is planner _and_ scheduler it is a single point of failure, and one bad plan shouldn't cost more than a click.

---

## 5. Blocked: two kinds, and the Verify loop

The sharpest part of the product. Most of what makes agents useless in practice is a silent stall; this makes the stall visible and actionable.

| Kind          | Meaning                                                  | Resolution                  |
| ------------- | -------------------------------------------------------- | --------------------------- |
| `decision`    | The agent needs an answer ("OAuth or magic link?")       | You type, it resumes        |
| `needs_human` | Only a human can do it: a console, DNS, an account setup | Steps + link + **[Verify]** |

A `needs_human` blocker must be executable, not a plea:

> **Needs you:** Google OAuth redirect
>
> 1. Console → Credentials → OAuth client → Authorized redirect URIs
> 2. Add `http://localhost:3000/auth/callback`
> 3. Put the value in the local config the ticket named
>
> **[Verify]**

**The Verify button is the feature.** The agent declares a check it can re-run. You click it, the check passes, and the card walks itself back to In Progress. Without that loop you say "done", the agent retries, still fails, and trust is gone.

Rules the API enforces:

- A blocker with no reason and no unblock condition is rejected.
- `needs_human` requires at least one step _and_ a check command.
- No auto-resume. A blocked ticket moves only when a human acts.

**Notification budget: `needs_human` and Review. Nothing else pings.**

---

## 6. Review

The payoff. This is the screen that replaces chat.

- The agent moves its own card to Review and the diff is attached on arrival.
- Diff view: files changed, hunks, obvious noise collapsed.
- **Approve** → merge the ticket branch into the base branch, remove the worktree, card to Done.
- **Send back** → your note goes to the agent, same worktree, same session. No restart.
- **Cancel** mid-run kills the process and marks the ticket cancelled; the worktree is kept for inspection.

`done` is only reachable through a merge. That is the one irreversible step, and it always has a human behind it.

---

## 7. The riskiest assumptions

Order the work so the things most likely to kill the product get tested first. If one fails, stop and rethink.

| #   | Assumption                                                              | Tested in | If it fails                                                                         |
| --- | ----------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------- |
| R1  | We can drive pi programmatically and get a usable diff back             | **M0**    | Everything else is hypothetical. Try ACP or another harness before building UI.     |
| R2  | The orchestrator writes specs good enough to run unedited               | **M2**    | The whole V1 collapses. Fall back to a form-first ticket, or drop to manual filing. |
| R3  | An agent reliably updates its own status without nudging                | **M3**    | "Status can't lie" is wrong. Pivot to human-set status, or drop the product.        |
| R4  | A local server can be locked down enough to be trusted with repo writes | **M1**    | Ship a CLI-only TUI instead of a web board.                                         |
| R5  | `needs_human` blockers get resolved instead of stalling                 | **M5**    | The best differentiator is dead weight. Cut it, don't polish it.                    |
| R6  | The board beats chat for Mo over two weeks                              | **M7**    | Kill it. The kill criteria already exist.                                           |

R2 is the new one, and it's the biggest: if you have to rewrite every spec the orchestrator proposes, the modal is a form with extra steps and the product is just a prettier way to file tickets.

---

## 8. Milestones

Each milestone can land as several focused PRs, merged only with Mo's explicit approval. Estimates are relative size, not promises.

### M0 — Harness spike (throwaway) · ~1 session

The only milestone allowed to produce code we delete.

- Spawn `pi --mode rpc`, send a prompt, read the JSONL event stream
- Run it in a throwaway worktree inside a scratch repo, capture the diff
- Write down the exact event shapes: message deltas, tool calls, usage, end-of-turn

**Exit:** a transcript showing a prompt in, events out, a unified diff at the end.
**Deleted after:** yes. Only the notes survive, folded into `AgentRuntime`.

### M1 — Board skeleton · ~2 sessions

A server, a schema, and a board that renders from it. No creation UI, because nothing creates tickets by hand.

- `zelio` boots Hono on `127.0.0.1:0`, prints a URL with a one-time token, opens the browser
- Per-launch token on every request; Origin/Host allowlist; no CORS
- SQLite in `.zelio/`, migration runner, `tickets` + `comments` tables
- React board: Todo / In Progress / Blocked / Review / Done, reading from the API
- SSE stream so cards move without polling

**Exit (R4):** board renders empty. A request without the token gets 401; a foreign Origin is rejected; cards move live when a row changes.
**Deliberately missing:** any way to create a ticket.

### M2 — Orchestrator, and the confirmation modal · ~4 sessions

The load-bearing milestone and the R2 test. Budget for two rewrites of the prompt.

- `assistant` profile: read-only repo access, no worktree, no writes
- Orchestrator chat in a panel; it can list tickets and read files, nothing else
- A `propose_tickets` tool that emits specs, validated against the gate
- The confirmation modal: list of cards, inline edit, per-card checkbox, flags, no check-all
- Confirm writes the tickets as `draft` and marks the checked ones confirmed, with a timestamp
- Nothing runs yet. The orchestrator cannot start anything in this milestone.

**Exit (R2):** describe three real goals; count how many specs you'd accept with zero edits. Under two of three, the spec prompt is the problem — fix it before adding execution.
**Deliberately missing:** anything that executes.

### M3 — Run, allocate, and status ownership · ~4 sessions

The R3 test, and where the board starts driving itself. It lands in slices so execution, observability and status ownership are reviewed separately.

#### M3a — Worktree per ticket · done

- Worktree at `.zelio/worktrees/T-12`, branch `feat/<title-slug>` (`feat/t-<id>` when the title has nothing git can use; `-2` when another ticket already claimed the slug), created on `queued → in_progress`
- Idempotent: a restart after blocked/review reuses the same checkout
- Refuses not-a-repo, no commits, path conflicts and unsafe ids before changing ticket state

#### M3b — Run, observe, cancel

- `AgentRuntime` + `pi-rpc`, built from the M0 notes
- Spawn the agent with the ticket worktree as cwd and a prompt built from the ticket spec
- Stream live per-ticket `run_status` (tool label and elapsed time) over SSE; the dashboard shows it without inventing board state
- Cancel kills the process and keeps the worktree
- On settle, capture `git status` and `git diff` in the worktree

#### M3c — Status ownership

- Per-ticket token and an agent-callable status contract
- The agent moves `in_progress → review` or `blocked`; status is never inferred from stdout
- Running cards lock: comment or cancel, nothing else
- The dashboard reflects moves through the existing `ticket_updated` SSE
- The orchestrator sees the new state on its next turn through `<board>`

#### M3d — Allocate and queue

- On confirm the orchestrator allocates, up to a cap of 2
- Extra tickets wait as queued and start as slots free
- Cancel on every running card

**Exit (R3):** run three real tickets; count how often self-reported status matches reality. If it drifts more than once in three, stop and rethink before building Review.

**Visibility rule:** runtime events never write ticket status directly. The agent moves its own card through the status contract, the same way it will leave comments later.

**Orchestrator context:** the planner sees ticket state from `<board>` each turn. Live run events stay out of the planner prompt; richer context such as blocker reason, comments or diff summary arrives with M4/M5.

### M4 — Typed comments · ~2 sessions

The agent → board channel, harness-agnostic.

- `zelio ticket comment T-12 --type decision --text "..."` inside the worktree
- Per-ticket token in the agent's environment, so a ticket can only comment on itself
- Three types: `decision`, `blocker`, `done`. Blockers carry a kind per §5. No free-form thread.
- Timeline renders them differently — a blocker looks like a blocker

**Exit:** the agent leaves a comment mid-run and it appears on the card within a second, attributed to the right ticket.
**Why a CLI and not prompt parsing:** output formats change; a CLI contract doesn't. Claude Code and Gemini get it for free later.

### M5 — Blocked, and the Verify loop · ~3 sessions

Pulled ahead of Review on purpose: a blocked ticket needs no diff, and this is the differentiator.

- `needs_human` form: numbered steps, a link, a check command
- The check runs read-only, from an allowlist, with a timeout — a check declared by an agent is still untrusted input
- **[Verify]** re-runs it and, on pass, returns the card to In Progress
- `decision` blockers get an answer box and resume
- Browser notification for `needs_human` only; terminal bell as fallback

**Exit (R5):** a ticket blocking on missing configuration — supply it, click Verify, watch the card walk itself back to In Progress. Then break the network mid-run and confirm the ticket ends up Blocked with a stated reason, not spinning.

### M6 — Review, approve, send back · ~3 sessions

- Diff attached when the agent moves its own card to Review
- Diff view: files changed, hunks, noise collapsed
- **Approve** → merge, remove the worktree, Done
- **Send back** → note to the agent, same worktree, same session
- `main` is never touched without explicit approval

**Exit (V1 bar):** three confirmed tickets, two run in parallel, one blocker handled, two diffs reviewed, one merged and one sent back and finished on the second attempt.
**Deliberately missing:** conflict resolution beyond a clear error.

### M7 — Two weeks of dogfooding, no code

Use it on real work daily. Keep a log: every time the board got in the way, every time Mo dropped to a terminal, every blocker that turned out to be unactionable, every spec that needed rewriting.

- **Pass:** two weeks of daily use, terminal opened only for things that aren't agent work.
- **Fail:** it gets opened to talk to an agent. The board is decoration; kill or re-scope.

---

## 9. Technical decisions

| Topic        | Decision                                                          | Why                                                              |
| ------------ | ----------------------------------------------------------------- | ---------------------------------------------------------------- |
| Language     | TypeScript, Node 22+                                              | One language across CLI, server, web.                            |
| CLI          | The product. `npx zelio` is the install story.                    | Web UI is its window, not a separate app.                        |
| Server       | Hono on `127.0.0.1:0`                                             | Tiny, no build step, easy to embed.                              |
| Web          | React + Vite, served by the CLI from `dist/web`                   | Keeps a Tauri wrapper possible later without a rewrite.          |
| State        | SQLite in `.zelio/`, per repo                                     | Local-first, survives crashes, no server to lose it.             |
| Realtime     | SSE for cards and timelines; plain HTTP for mutations             | One direction is all we need; SSE reconnects for free.           |
| Runtime      | `AgentRuntime` interface, `pi-rpc` first, `acp` second            | Adding a harness should be an adapter, not a refactor.           |
| Isolation    | One git worktree + branch per ticket                              | Parallel work stays mergeable; a failed attempt doesn't pollute. |
| Orchestrator | Read-only on the repo root, no worktree                           | It reads code to write specs; it must never write code.          |
| Security     | Per-launch token + Origin/Host allowlist, no CORS                 | The API can write files and run commands. Treat it like a shell. |
| Checks       | Verify commands run read-only, allowlisted, with a timeout        | A check declared by an agent is untrusted input.                 |
| Comments     | CLI subcommand with a per-ticket token                            | Harness-agnostic and auditable.                                  |
| Tests        | Vitest, integration tests against a real temp git repo, not mocks | Worktree and merge logic is exactly what mocks get wrong.        |

### Ticket lifecycle

```
proposed ─confirm→ todo ─allocate→ queued ─slot free→ in_progress
                                                        ├→ blocked ─verify/answer→ in_progress
                                                        ├→ review ─approve→ done
                                                        │         └send back→ in_progress
                                                        └→ cancelled
```

Rules the code enforces, not the docs:

- `in_progress` is only reachable from a **confirmed** ticket
- The UI cannot drag a ticket out of `in_progress`; it can only comment or cancel
- Only the owning agent (or the user) moves `in_progress` → `review` / `blocked`
- A blocker without a reason and an unblock condition is rejected at the API
- `needs_human` without steps and a check command is rejected
- `done` is only reachable through a merge

---

## 10. Repo layout

```
src/
  cli.ts              entry, arg parsing, boot
  server/             hono app, auth middleware, routes, SSE
  db/                 schema, migrations, queries
  runtime/            AgentRuntime interface
    pi-rpc.ts         MVP
    acp.ts            later
  orchestrator/       planner session, propose_tickets tool, prompt
  worktree/           create, remove, merge
  checks/             verify command runner (allowlist, timeout)
  web/                React board, confirmation modal
test/
  integration/        real temp repos
docs/
  PLAN.md             this file
  DECISIONS.md        written by decision tickets
```

---

## 11. Working rules

- Branch per milestone: `feat/m1-board`, `fix/…`, `docs/…`
- Conventional commits, squash-merge, one commit per milestone on `main`
- **Nothing merges to `main` without Mo's explicit go-ahead.** Not by the agent, not by a bot, not because it's green.
- PR body: what changed, what was verified, what's deliberately missing
- README's Roadmap is the one-line summary; this file is the detail

---

## 12. Open questions

1. **Where do the first 20 users come from?** Nothing here helps if nobody hears about it. Answer before M6.
2. **Does the orchestrator run on the repo root read-only, or in a disposable worktree?** Read-only is simpler; a worktree is safer if it ever needs to run a build.
3. **Do unconfirmed draft cards clutter the board?** They're ghosted, but a bulk proposal you ignore half of leaves debris. Watch the dogfood log.
4. **Three send-backs probably means the ticket was bad, not the agent.** Should the board say that out loud?
5. **Plan file vs. GitHub issues.** Does each milestone become an issue, or does this file stay the source of truth?
