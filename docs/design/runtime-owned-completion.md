# Runtime-owned completion

Status: in progress on `feat/runtime-owned-completion`.

## Problem

A developer run decides for itself when a ticket is done, whether it is
blocked, and when to commit, push and open the pull request. The board then
validates those claims (`report_result`, command evidence, review gates) and
steers the agent with ever longer prompts. A cheap developer model takes the
cheapest exit: Review needs evidence, Blocked needs two strings. On Nov 10 most
Luna runs ended in 1–3 minutes as Blocked or without a status.

## Decision

Done is observed by the runtime, not claimed by the agent.

1. A ticket carries `verify`: the commands that decide it is done, written by
   the planner (usually explicit-path test files that fail before the change).
2. When the developer's turn ends, the runtime runs `verify` plus the In
   Progress workflow checks in the worktree.
   - All pass → the runtime commits (refusing secret-looking files), pushes the
     branch, opens or reuses the pull request, and moves the ticket to Review
     with the check results as the done comment.
   - A check fails → its output is sent back into the same session and the
     developer continues. After a bounded number of rounds the ticket is
     escalated with the failing output as evidence.
3. The developer never commits, pushes, opens pull requests or reports Review.
   `report_result` remains only for a genuine blocker (to be replaced by an
   escalation to the lead model in step 2).

Process instructions (commit, push, delegation, reporting) are board-owned and
have no place in a ticket; the planner drops them from a pasted brief.

## Pieces

| Piece                                 | Files                                                         |
| ------------------------------------- | ------------------------------------------------------------- |
| Check runner, safe commit, publish    | `src/run/finish.ts`                                           |
| `verify` on tickets and planner cards | `src/db/db.ts`, `src/orchestrator/contract.ts`, server routes |
| Async continuation hook               | `src/run/types.ts`, `src/run/pi-rpc.ts`                       |
| Completion gate in the run manager    | `src/run/manager.ts`                                          |
| Developer prompt rewrite              | `src/run/prompt.ts`                                           |

## Step 2: the lead before the person

A verified ticket no longer lands in Blocked straight from the developer. In the
three places it used to (checks still failing after the verification rounds,
the developer reporting a blocker, attempts exhausted without a status) the
board first consults the **lead**: the planner's stronger model, run strictly
read-only (`read`, `grep`, `find`, `ls` on pi; the read-only sandbox on Codex)
in the ticket's worktree, with the ticket, the failure output, the diff and the
developer's last commands. It answers with one decision:

| Decision  | What the board does                                                                     |
| --------- | --------------------------------------------------------------------------------------- |
| `guide`   | Records the guidance and restarts the developer with it in the brief.                   |
| `revise`  | Fixes a wrong verify command or acceptance, records the change, restarts the developer. |
| `ask`     | Blocks the ticket as _needs you_ with one question and two to four options.             |
| no answer | Blocks the ticket as before.                                                            |

At most two consults per ticket (counted from the lead's comments, so it
survives restarts); after that the ticket blocks as before. `ZELIO_LEAD=off`
turns the lead off.

The new-task dialog and the ticket drawer show the verify commands; the dialog
edits them as one `label | command` line each.

## Step 3: the new-task planner in three passes

One planner turn used to do everything in sequence (reading, questions, the
card) with up to thirty tool calls at four to five seconds each; on Nov 10 a
draft took 85–170s. The dialog now runs:

1. **Intake** (`mode: "intake"`, five tool calls): asks the person its questions,
   writes the card at once for a small change, or names up to three research
   questions.
2. **Research**: read-only scouts on the developer model answer those questions
   in parallel (`src/orchestrator/research.ts`), while the person answers.
3. **Draft** (`mode: "new-task"`, six tool calls with findings, twelve without):
   writes the cards from the cited findings instead of touring the repo again.

With no questions, the intent request runs all three passes itself; the web
dialog is unchanged. Every pass is a planner_turns row (`intake`, `research`,
`new-task`), so the gain is measurable. `ZELIO_RESEARCH=off` skips research.

## Next steps

- Codemap: per-module summaries and a file-to-test map updated on merge, so
  intake can card more changes without reading.
- Replay evals over past tickets: time to first question, time to card,
  tickets reaching Review without a person, lead consults per ticket.
