# Outside review — the idea against the code

Written 2026-11-02. An outside read of `README.md`, `docs/PLAN.md`, `docs/pi-rpc-notes.md` and the current `src/`. This is not a code review. It asks one question: do the plan's load-bearing pieces survive contact with what is actually built?

Argue with it. Nothing here is a request to change direction; most of it is a list of places where the docs currently promise more than the code enforces.

Severity: **P1** breaks a stated invariant or the first run, **P2** costs the person a terminal or makes a doc wrong, **P3** tidy.

## Verdict

The thesis is right and unusually well argued. "Chat is a serial interface for parallel work" names the real problem, and the three failure modes — no state, no ownership, no review surface — are the correct three. The line that matters most is the one about the interesting problem being supervisability rather than autonomy, because it is the only framing in this space that leads somewhere other than "more agents".

Two of the design rules are already true in code: a worktree per ticket, and the human merges. The third and most valuable one — **status can't lie** — is currently enforced by the agent's goodwill, and the board can still sit on `In Progress` with nothing running. That is the failure mode the product exists to remove, so it is finding #1.

The second structural problem is sequencing: the milestone that answers the kill question (M7, "does the board beat chat") needs Approve and Send back to exist. Until M6 lands, R6 cannot be tested, so the riskiest assumption is the last one tested — which is the opposite of what §7 says the order is for.

## What survives review

Do not trade these away for speed.

- **Board-as-record.** Agent output lands on the ticket, so a crashed agent loses nothing. This is the whole difference between Zelio and `tmux` plus three terminals, and it is already built (`comments`, `agent_runs`).
- **Typed comments instead of chat.** Three event kinds with meanings the board can act on, rather than a thread with a sidebar. Most products in this space would have shipped the sidebar.
- **`needs_human` with a check command and Verify.** The best idea in the plan. Without re-running the check, "blocked" is just a politer word for stalled. Worth protecting even if Review slips.
- **Worktree per ticket, branched from `main`, not from whatever HEAD happens to be.** `src/run/worktree.ts` gets this right, including the candidate order between local `main` and `origin/main`.
- **The cap as a review-bandwidth decision.** Correctly framed as a product constraint rather than a technical one. Nobody reviews ten diffs.
- **Integration tests against real temp git repos.** Worktree and diff behaviour is exactly what mocks get wrong, and the suite spends its effort there.
- **"Preference wearing a lab coat."** Fresh repo means least evidence and biggest blast radius, so 2–3 options instead of one confident recommendation. That is taste, and it is the kind of line that keeps the rest honest.

## Findings

### 1. "Status can't lie" is voluntary — P1

**Where.** `src/run/prompt.ts` (the agent must `curl` `$ZELIO_STATUS_URL`), `src/run/manager.ts:144` (`settle`), `src/run/manager.ts:347-363` (a run that ends on its own).

**Claim.** A run that finishes without a status report is recorded as `completed`, the strip says "Run finished", and the ticket stays in whatever state it was — normally `in_progress`, forever. Nothing on the server notices that the run ended. `settle()` only runs when the agent has already reported, and the transition route only moves on an agent request.

**Why it matters.** PLAN §1 says "if a card says In Progress and nothing is running, the product is dead". That state is reachable today with no misuse at all: a model that runs out of context, a truncated turn, a crash, or simply forgetting to `curl`. The invariant is the one thing the README promises above everything else, and it depends on the least reliable actor in the system.

**Smallest fix.** Treat the run lifecycle as evidence rather than inferring status from output. When a run settles and the ticket is still `in_progress`, move it to `blocked` with `blocker_kind: needs_human` and a generated reason ("the agent finished without reporting a status"), or add a distinct `stalled` flag the card renders as "Run finished — no status reported". The second is more honest and needs no new states; the first is already supported by the API.

**How you would know it is fixed.** Kill a run between `git commit` and the status `curl`, with a test that asserts the card is no longer `in_progress` afterwards.

### 2. Review is the payoff and review is not built — P1 for positioning

**Where.** `src/run/diff.ts` captures `git status` and `git diff` on settle, but there is no approve, no merge and no send-back anywhere in `src/`. The Review column renders "Nothing merged yet."

**Why it matters.** The pitch is "you review a diff, not a transcript". Today the diff is captured into `agent_runs.git_diff` and the person still chooses it against their own editor, which means the payoff for reading three of these is a `git diff` in a pane. That is not a bug — M6 is simply not built — but the README describes the product in the present tense, and the roadmap's own review box is unchecked, so the only differentiator is in the future.

**Smallest fix.** Two things, cheap, both before the full diff viewer: Send back (re-prompt in the same worktree, which you already own) and Approve (merge the ticket branch locally, remove the worktree, move to Done). A raw unified diff with file headers is enough for the first version; "collapse noise" is a later refinement.

**How you would know it is fixed.** The M6 exit criterion, unchanged: three tickets, one merged, one sent back and finished on the second attempt.

### 3. `gh pr create` is part of "done" — P1 for the first run

**Where.** `src/run/prompt.ts:22` instructs the agent to push the branch and open a pull request, and to leave a `done` comment with the URL before reporting review.

**Why it matters.** On a repo with no remote, a non-GitHub host, or an unauthenticated `gh`, the agent's documented definition of done is unreachable — and `done` is what gates Review. It also contradicts the README's "everything stays on your machine": pushing a branch to someone's origin is a much larger trust ask than a local board implies, and it happens on the first ticket.

**Smallest fix.** Make `done` mean commit plus status report. Make the PR best-effort: attempt it when a remote exists, record the URL if one comes back, and never treat its absence as failure. Say so in the prompt in those words.

**How you would know it is fixed.** Run one ticket in a repo with no remote and watch it reach Review.

### 4. README and PLAN describe two different products — P2

**Where.** `README.md` ("The flow", 1–7) versus `docs/PLAN.md` §1 and its non-goals.

**Claim.** The README sells capture → promote → assign from a dropdown → Start button → drag. The plan explicitly rules all of that out: no manual filing, no drag-and-drop, no assign dropdowns, no Start buttons, the orchestrator is the front end. Roughly the same split on harnesses: the README sells pi, Claude Code, Gemini CLI and ACP; the plan's non-goals say any harness other than pi.

**Why it matters.** The README is the only artefact a reader judges, and it currently describes a larger product than the plan intends to build. A reader who likes the README is being sold the manual board; a reader who likes the plan is being sold the orchestrator. Both are coherent products. One of them is not this one.

**Smallest fix.** Pick per milestone and be explicit. If the orchestrator-first V1 is the bet, the README's flow section should describe the conversation and the confirmation modal, and "assign" should become something the plan does. Keep the harness list, but under a heading that says what actually runs today.

### 5. The orchestrator is planner and scheduler — P2

**Where.** `docs/PLAN.md` §4, and `src/server/app.ts` (`/api/tickets/:id/transition`, `/api/orchestrator/confirmed`).

**Why it matters.** The plan acknowledges the single point of failure and answers it with Cancel per card. Cancel is a kill switch, not a recovery path: once the planning conversation is confused or reset, a confirmed ticket cannot be started except by the orchestrator's judgement, even though it is approved, spec'd and idle. Confirmation is informed consent to run — so a confirmed ticket that is not running, with a free slot, is a bug the person cannot fix from the board.

**Smallest fix.** Make "start this confirmed ticket" a board action the server honours independently of the planner, and let the orchestrator be one (preferred) caller of it rather than the only one. This does not reintroduce a Start button in the flow; it reintroduces a Start button in the failure case, which is what the kill switch is for.

**How you would know it is fixed.** Reset the conversation, then start a confirmed ticket with a free slot and no orchestrator turn.

### 6. Merge conflicts will land on the person — P2

**Where.** `src/run/worktree.ts:88-101`, PLAN §4 ("conflicts are a badge, not a block").

**Why it matters.** Every ticket branch starts from `main`. Ticket 2, merged after ticket 1, will need a rebase whenever they touch the same file — and `likely_files` overlap is the one thing the plan is happy to warn about rather than refuse. Badge-at-plan-time is the right call. The problem is what happens at merge time: if the resolution is a manual rebase in a terminal, M7 records it as a failure, and overlapping tickets are exactly the common case in a small repo.

**Smallest fix.** Rebase-on-send-back, in the same worktree that already exists: the existing send-back path re-prompts, and a rebase before the re-prompt turns "your agent conflicts" into "the agent resolves the conflict". A plain error message is acceptable for V1 merge; a merge that silently requires a terminal is not.

### 7. The roadmap is stale — P3

Seven unchecked boxes, of which queue, worktrees, typed comments and status ownership are done and shipped on `main`. An all-unchecked roadmap next to a working system reads as abandoned rather than early.

**Smallest fix.** Tick what landed, and date the section so it ages visibly.

### 8. Notes on the mockup — P3

Four columns and nothing else is the right call. The column subtitles — "Nothing needs you.", "No diffs waiting." — are doing more work than the titles, because they state the board's question in the person's terms. Keep them.

The Linear reference (`design/panels.png`) is a busier product than this one: five columns, priorities, assignees, sub-task counts. The handoff mockup is closer to right, and the contrast is worth writing down so the quiet version survives the first "let's add an assignee field" request.

## Suggested sequencing

The plan's own ordering test is "work the assumptions most likely to kill the product first". By that test the current order is inverted:

1. **M3e — run ended without a status report.** Protects the only invariant the README promises above all others, and it is small.
2. **M6 — approve, merge, send back.** Unlocks R6 and M7, which is the kill criterion for the whole product.
3. **M5 — blocked and Verify.** The best differentiator, and the one that needs the most design care, so it benefits from being built after the review loop is real.
4. Everything else — orchestrator context, notifications, the second harness.

The counter-argument for the plan's order is that M5 needs no diff and is therefore cheaper and safer to land before merge exists. That is true, and it is exactly why merge keeps sliding.

## What would change my mind

- **If diff review in an editor is already comfortable**, #2 drops to P2 and the value has to come from state and ownership alone. Watch the M7 log for how often the person drops to `git diff`.
- **If self-reported status turns out reliable in practice** (R3 passing cleanly over three tickets), #1 becomes a nicety rather than a prerequisite. It should still be built, because the failure is silent and the cost of noticing late is a dead board.
- **If the first ten users run Zelio on repos without remotes or without `gh`**, #3 is the highest-priority item on this list, ahead of #1, because nothing else gets exercised.
