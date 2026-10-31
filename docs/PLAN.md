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

### The one-line positioning

> You only touch the board when an agent needs a human.

Everything below follows from that. Most tickets should need nothing from you until they reach Review — and when something does need you, it says exactly what, in a form you can act on.

### Non-goals for the MVP

Cut now, revisit later. Each one costs weeks.

- Fully autonomous autopilot (planner proposes, never runs)
- Any harness other than pi
- Multiple profiles beyond one usable `developer` and one `assistant`
- Notifications beyond a browser notification
- Billing, licensing, login
- Hosted anything
- Windows support
- Free-form chat threads on tickets

---

## 2. The riskiest assumptions

Order the work so the things most likely to kill the product get tested first. If one of these fails, stop and rethink — don't build around it.

| #   | Assumption                                                              | Tested in | If it fails                                     |
| --- | ----------------------------------------------------------------------- | --------- | ----------------------------------------------- |
| R1  | We can drive pi programmatically and get a usable diff back             | **M0**    | Everything else is hypothetical. Fall back to ACP or a different harness before building UI. |
| R2  | An agent will reliably update its own ticket status without nudging     | **M4**    | The core thesis ("status can't lie") is wrong. Pivot to human-set status or drop the product. |
| R3  | A local server can be locked down enough to be trusted with repo writes | **M1**    | Ship as a CLI-only TUI instead of a web board.   |
| R4  | `needs_human` blockers actually get resolved instead of stalling        | **M6**    | The best differentiator is dead weight. Cut it rather than polish it. |
| R5  | The board beats chat for Mo over two weeks                              | **M9**    | Kill it. The kill criteria already exist.       |

R1 is why M0 exists: one week of UI work before a harness spike is a week of throwing it away.

---

## 3. Creation: two doors, one card

There is no separate "wish" lane. A wish is just an unfinished ticket.

Two ways a card appears in **Todo**:

| Door                       | Produces                        | State     |
| -------------------------- | ------------------------------- | --------- |
| `+ Add Task` on the board  | A title and nothing else        | `draft`   |
| The planner/author panel   | A filled spec, or 2–7 of them   | `draft`   |

Both land in Todo as `draft`. Both need the same confirmation before they can be started. There is one column and one concept — only the completeness differs.

### `draft` vs `ready`

`ready` means the spec is checkable, nothing more. It is not a judgement of quality.

| Field               | Needed for `ready`                                                |
| ------------------- | ----------------------------------------------------------------- |
| Goal                | one sentence, the outcome not the activity                        |
| Out of scope        | at least one thing explicitly excluded                            |
| Acceptance criteria | written as things you can check (a test, a command, a file)       |
| Likely files        | best guess, used for conflict badges                              |

Missing any of these → the card stays `draft`, visually ghosted, marked "needs detail", and **Start does not exist**. Profile is a separate flag, so "who" and "go" never get tangled.

### Where confirmation happens

On the cards, in the board — or in a modal that is a **view over the same cards**. Never a separate state.

- Approve in the modal, cards land in Todo as `ready`, modal closes, the board still shows what you approved and when.
- Nothing may exist only inside the modal. The board is the record; a decision that lives only in scrollback is the thing we're replacing.
- No focus stealing. Either you asked for the proposals, or there's a non-blocking "3 drafts ready" affordance you click.

### Guards that keep suggestions honest

1. **The agent may not author the acceptance criteria from its own taste.** If the same agent writes the criteria and does the work, both agree with each other and the check is theatre. Derive from the user's words and from repo evidence; anything else is a flagged guess.
2. **Every guessed field carries a visible flag** with one line of what was assumed ("assumed OAuth, not email+password"). You fix or confirm. A question makes you write prose; a flagged prefilled field is one click.
3. **More than 2 flags means the ticket is the problem**, not the agent. Don't answer five questions — rewrite the title.
4. **Bulk: cap the batch at 5–7**, edit before create, and confirm **per card**. An "approve all" button becomes the only button anyone clicks.

### Fresh repo, no evidence

When there's nothing in the repo to derive from, it's a decision, not a ticket:

- The agent proposes **2–3 viable options with real tradeoffs** — never one confident recommendation. On a fresh repo that's just its preference wearing a lab coat.
- The first ticket becomes *"choose the auth approach, write it in `docs/DECISIONS.md`"* — an artifact, not a diff.
- The build is the next ticket.
- The decision gets recorded permanently, or every later agent picks differently and the repo becomes a patchwork of four opinions.

Fresh repo = least evidence, most freedom, biggest blast radius. Smallest possible first ticket.

---

## 4. The planner

Planning is conversation. Iterating on scope in a chat beats filling a form, and that's the one place chat earns its keep.

**One planner conversation per board, never per ticket.** The planner is a singleton. It sees the board, discusses goals, proposes and edits cards, assigns profiles. Its output is always tickets.

The moment each card gets its own thread, this is a chat app with a kanban sidebar and the thesis is gone.

Guards:

- **Rationale on the card.** When the planner creates or splits a card it writes a one-line why onto the card ("split from goal X because Y"). The conversation is the means of planning; it is never the record.
- **It proposes `draft`, not `in_progress`.** It can assign. It cannot start. It never writes to the repo and never merges.
- **Scoped, not general.** If you ask it to do work, it makes a ticket. That's the difference between a planner and the chat we're replacing.
- **Same panel as ticket authoring.** One singleton, two jobs: plan a goal, fill in a spec.

---

## 5. Assignment, and why drag-and-drop mostly dies

Assigning is cheap and has no side effects, so it's the orchestrator's job. It knows the profiles, the caps, and which tickets share files. The user should not be a scheduler.

| Action       | Who does it                  | Side effects                    |
| ------------ | ---------------------------- | ------------------------------- |
| Promote      | user or planner              | none                            |
| Assign       | **planner, freely**          | none — it's a proposal          |
| Start        | **user, one card per click** | worktree, process, repo writes  |
| Approve/merge| user                         | lands on the base branch        |

**Start stays a human click, per card.** Always. Assignment is a proposal; starting is the commitment. This is the whole `assign ≠ run` rule, and it's what keeps the board trustworthy. An explicit Start button *inside* the review modal is fine — one card per click. "Approve all → all start" is auto-pickup wearing a modal, and it's out.

**Conflicts are a warning, not a block.** Two agents in separate worktrees can safely edit the same file; the pain shows up at merge. Compute overlap from `likely_files` plus dependency edges and show a badge ("these two touch `auth.ts`"). Don't refuse.

**What dragging was buying: nothing.** Status belongs to the agent, assignment to the planner. That leaves the user three buttons — **Start**, **Approve**, **Send back**. The board stops being a manipulation surface and becomes a review surface, which is right for work the human doesn't do.

One guard: free assignment means the board fills with assigned cards you stop reading. Keep the 2-slot cap on *running*, and show assigned-but-not-started as visibly queued.

---

## 6. Blocked: two kinds, and the Verify loop

This is the sharpest part of the product. Most of what makes agents useless in practice is a silent stall; this makes the stall visible and actionable.

| Kind           | Meaning                                                    | Resolution                     |
| -------------- | ---------------------------------------------------------- | ------------------------------ |
| `decision`     | The agent needs an answer ("OAuth or magic link?")          | You type, it resumes            |
| `needs_human`  | Only a human can do it: console, DNS, secrets, a purchase  | Steps + link + **[Verify]**     |

A `needs_human` blocker must be executable, not a plea:

> **Needs you:** Google OAuth redirect
> 1. Console → Credentials → OAuth client → Authorized redirect URIs
> 2. Add `http://localhost:3000/auth/callback`
> 3. Paste the client ID into `.env` as `GOOGLE_CLIENT_ID`
>
> **[Verify]**

**The Verify button is the feature.** The agent declares a check it can re-run. You click it, the check passes, and the card walks itself back to In Progress. Without that loop you say "done", the agent retries, still fails, and trust is gone. With it, this is the moment the product proves itself.

Rules the API enforces:

- A blocker with no reason and no unblock condition is rejected.
- `needs_human` requires at least one step *and* a check command.
- No auto-resume. A blocked ticket moves only when a human acts.

**Notification budget: `needs_human` and Review. Nothing else pings.**

---

## 7. Milestones

Each milestone is one PR. Each PR merges only with Mo's explicit approval. Estimates are relative size, not promises.

### M0 — Harness spike (throwaway) · ~1 session

The only milestone allowed to produce code we delete.

- Script that spawns `pi --mode rpc`, sends one prompt, and reads the JSONL event stream
- Run it in a throwaway git worktree inside a scratch repo
- Capture the resulting diff and print it
- Write down the exact event shapes we get: message deltas, tool calls, usage, end-of-turn

**Exit:** a terminal transcript showing a prompt going in, events streaming out, and a unified diff at the end.
**Deleted after:** yes. Only the notes survive, folded into `AgentRuntime`.

### M1 — Skeleton that boots · ~2 sessions

The shell: a CLI, a guarded local server, a schema, an empty board.

- `src/cli.ts` — `zelio` boots the server, prints a URL with a one-time token, opens the browser
- `src/server/` — Hono on `127.0.0.1`, random port, per-launch token required on every request
- Origin/Host check so no random web page can drive the API
- SQLite in `.zelio/zelio.db` (gitignored), migration runner, `tickets` table with `draft`/`ready` state
- `src/web/` — React, Todo / In Progress / Blocked / Review / Done columns render from the API

**Exit:** `pnpm dev` opens an empty board. A request without the token gets 401, and one with a foreign Origin is rejected.
**Deliberately missing:** any way to create a ticket.

### M2 — Capture, and the ready gate · ~2 sessions

Manual path first, no agent involved. Proves the UX before there's a model to blame.

- `+ Add Task` in Todo creates a `draft` card with a title
- Inline edit of goal / out of scope / acceptance / likely files
- Validation gate: missing fields keep the card `draft` and ghosted, with no Start
- Confirm action per card, with a "confirmed at" stamp
- Board shows draft vs. ready clearly at a glance

**Exit:** create three cards, confirm one, and verify only the confirmed one can be assigned. Try to confirm with empty acceptance criteria and get refused.
**Deliberately missing:** the author agent (M8 plugs into this flow), profiles, running anything.

### M3 — Profiles and assignment · ~2 sessions

Who does the work, decided before it starts.

- `profiles` table: name, harness, model, system prompt, tool scope, `touches_repo`
- One seeded `developer` profile on pi
- Assign from a dropdown; nothing spawns
- Conflict badge from `likely_files` overlap and dependency edges — warn, don't block
- Assigned-but-not-started reads as queued

**Exit:** assign a ticket, close the app, reopen — assignment is still there and nothing ran.
**Deliberately missing:** the planner assigning on its own (M8), concurrency caps (only one runnable thing exists).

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

- `zelio ticket comment T-12 --type decision --text "..."` as a CLI subcommand inside the worktree
- Per-ticket token in the agent's env so a ticket can only comment on itself
- Three types: `decision`, `blocker`, `done`. Blockers carry a kind (`decision` / `needs_human`) per §6. No free-form thread.
- Timeline renders them differently — a blocker looks like a blocker

**Exit:** the agent leaves a comment mid-run and it appears on the card within a second, attributed to the right ticket.
**Why a CLI and not prompt parsing:** output formats change; a CLI contract doesn't. It also works for Claude Code and Gemini later for free.

### M6 — Blocked, and the Verify loop · ~3 sessions

Pulled ahead of Review on purpose: a blocked ticket needs no diff, and this is the differentiator.

- `needs_human` blocker form: numbered steps, a link, and a check command
- Agent declares the check; the server runs it read-only on demand
- **[Verify]** re-runs the check and, on pass, returns the card to In Progress
- `decision` blockers get a plain answer box and resume
- Browser notification for `needs_human` only; terminal bell as fallback
- Required fields enforced at the API: no bare "blocked"

**Exit (R4 test):** a ticket blocking on a missing env var — fill it in, click Verify, watch the card walk itself back to In Progress. Then break the network mid-run and confirm the ticket ends up Blocked with a stated reason instead of spinning.

### M7 — Review, approve, send back · ~3 sessions

The payoff. This is the screen that replaces chat.

- Agent moves its own card to Review and the diff is attached on arrival
- Diff view: files changed, hunks, obvious noise collapsed
- **Approve** → merge `zelio/T-12` into the base branch, remove the worktree, card to Done
- **Send back** → note goes to the agent, same worktree, same session. No restart.
- Cancel mid-run kills the process and marks the ticket cancelled; worktree is kept for inspection

**Exit (MVP bar):** two tickets in parallel worktrees, one merged, one sent back and finished on the second attempt, `main` never touched without an explicit click.
**Deliberately missing:** automatic conflict resolution beyond a clear error.

### M8 — The author and the planner · ~3 sessions

The one place chat earns its keep. Post-MVP, because you can't plan for agents you can't run.

- `assistant` profile: read-only repo access, no worktree, no writes
- Planner chat as a **singleton per board** — plan a goal, propose 2–7 draft cards, assign, write a rationale line on each
- Inline field suggestions for `+ Add Task`, reusing the M2 confirm flow
- Accepted fields turn solid; guesses keep their flags
- A modal that is a view over the same cards — nothing exists only inside it
- If you ask it to do work, it makes a ticket

**Exit:** "add email digests" in the planner produces 3 draft cards, you cut one, fix a flag, confirm two, and the planner assigns them. Start is still a click you make. Then ask the planner to implement one and confirm it refuses and offers a ticket instead.

### M9 — Two weeks of dogfooding, no code

The real test. Use it on real work daily. Keep a log: every time the board got in the way, every time Mo dropped to a terminal, and every blocker that turned out to be unactionable.

- **Pass:** two weeks of daily use, terminal opened only for things that aren't agent work.
- **Fail:** it gets opened to talk to an agent. The board is decoration; kill or re-scope.

---

## 8. Technical decisions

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
| Author/planner | Read-only on the repo root, no worktree, `touches_repo: false`       | It reads code to write specs; it must never write code.             |
| Security   | Per-launch token + Origin/Host allowlist, no CORS                        | The API can write files and run commands. Treat it like a shell.    |
| Checks     | Verify commands run read-only, allowlisted, with a timeout               | A check declared by an agent is still untrusted input.              |
| Comments   | CLI subcommand with per-ticket token                                     | Harness-agnostic and auditable.                                     |
| Tests      | Vitest. Integration tests against a real temp git repo, not mocks        | The worktree and merge logic is exactly what mocks get wrong.       |

### Ticket lifecycle

```
draft ─confirm→ ready ─assign→ assigned ─start→ in_progress
                                                    ├→ blocked ─verify/answer→ in_progress
                                                    ├→ review ─approve→ done
                                                    │         └send back→ in_progress
                                                    └→ cancelled
```

Rules the code enforces, not the docs:

- `start` is only reachable from `ready` **and** assigned, by an explicit human action
- The UI cannot drag a ticket out of `in_progress`; it can only comment or cancel
- Only the owning agent (or the user) moves `in_progress` → `review` / `blocked`
- `blocked` without a reason and an unblock condition is rejected at the API
- `needs_human` without steps and a check command is rejected
- `done` is only reachable through a merge

---

## 9. Repo layout

```
src/
  cli.ts              entry, arg parsing, boot
  server/             hono app, auth middleware, routes
  db/                 schema, migrations, queries
  runtime/            AgentRuntime interface
    pi-rpc.ts         MVP
    acp.ts            later
  worktree/           create, remove, merge
  checks/             verify command runner (allowlist, timeout)
  web/                React board
test/
  integration/        real temp repos
docs/
  PLAN.md             this file
  DECISIONS.md        written by decision tickets
```

---

## 10. Working rules

- Branch per milestone: `feat/m1-skeleton`, `fix/…`, `docs/…`
- Conventional commits
- **Nothing merges to `main` without Mo's explicit go-ahead.** Not by the agent, not by a bot, not because it's green.
- Squash-merge, so `main` stays one commit per milestone
- PR body: what changed, what was verified, what's deliberately missing
- README's Roadmap list is the one-line summary; this file is the detail. Tick items here, mirror them there.

---

## 11. Open questions

Not blocking, but they need answers before they become expensive.

1. **Where do the first 20 users come from?** Nothing in this plan helps if nobody hears about it. Answer before M7.
2. **Does the planner run on the repo root read-only, or in a disposable worktree?** Read-only is simpler; a worktree is safer if it ever needs to run a build.
3. **Is one `developer` profile enough to be useful?** Watch the dogfood log.
4. **What happens when the agent finishes but the diff is wrong?** Send back is one loop; three loops probably means the ticket was bad. Should the board say that out loud?
5. **Plan file vs. GitHub issues.** Does each milestone become an issue, or does this file stay the source of truth?
