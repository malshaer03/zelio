# App review — November 10, 2026

## Scope and evidence

This report combines the five findings from the deeper review with the four findings from the initial overview. It covers agent execution, worktree ownership and cleanup, retry checkpointing, cancellation, concurrency, verification, review visibility, and planner context.

Reviewed revision: [`bea7b665eff260113e1bf60fafd1b6193efc79bf`](https://github.com/malshaer03/zelio/commit/bea7b665eff260113e1bf60fafd1b6193efc79bf). Its application code matches the revision used for the review reproductions.

Reproductions used disposable repositories, a local bare repository as a test remote, synthetic secret data, and fake agents. They establish reachable failure paths, not incidents observed in a production installation. Source-reviewed findings are identified separately. This document records findings and recommended fixes; it does not implement them or claim a comprehensive security audit.

## Findings at a glance

| ID  | Severity | Finding                                                       | Evidence                                           |
| --- | -------- | ------------------------------------------------------------- | -------------------------------------------------- |
| 01  | High     | A fresh ticket can adopt and later delete an unrelated branch | Isolated reproduction                              |
| 02  | High     | Automatic retry checkpoints can commit private files          | Helper reproduction and retry-path inspection      |
| 03  | High     | Cleanup can remove a worktree before Codex actually exits     | Delete-endpoint reproduction with a fake agent     |
| 04  | High     | A mention can launch an agent after cancellation succeeds     | Concurrent-request reproduction                    |
| 05  | High     | Review can accept verification from an earlier run            | Gate-function reproduction and endpoint inspection |
| 06  | High     | The Changes view can omit earlier ticket work                 | Source review                                      |
| 07  | Medium   | Concurrent starts can exceed the configured agent limit       | Concurrent-request reproduction                    |
| 08  | Medium   | Detailed run traces are not durable in the board              | Source review                                      |
| 09  | Medium   | The planner lacks access to existing-ticket details           | Source review; agent capability gap                |

## 01. A fresh ticket can adopt and delete an unrelated branch

**Trigger and impact:** An existing branch matches the name generated from a new ticket's title and is not checked out. Branch selection checks checkout usage, then reuses the existing ref without establishing that the ticket owns it. The ticket can inherit unrelated changes. Once that branch is recorded on the ticket, retirement treats it as owned and deletes it locally and on `origin`.

**Observed:** A pre-existing `feat/add-search` branch contained unrelated, unmerged work. Starting a fresh ticket titled “Add search” reused that branch and exposed its files. Retiring the ticket deleted both the original local branch and its counterpart on the disposable remote. This removes branch references; it does not establish that Git objects are immediately unrecoverable.

**Recommended fix:** Reuse only a branch with established ticket ownership. Treat other existing refs as naming collisions, including refs that have no active checkout. Verify ownership again before destructive retirement.

**Regression check:** A fresh ticket with a colliding title gets a different branch, and closing it preserves the original local and remote refs.

Sources: [branch selection][branch-selection], [existing-branch reuse][branch-reuse], [retirement][branch-retirement].

## 02. Automatic retry checkpoints can commit private files

**Trigger and impact:** Before retrying a silent run, `commitAttempt` stages the entire worktree with `git add -A`. This includes untracked files that are not ignored, regardless of whether they belong to the intended change. A later branch push would include the checkpoint in its history, even if a later commit removes the file.

**Observed:** Calling the actual checkpoint helper in a disposable repository committed an initially untracked, unignored `.env` containing synthetic secret data. The run manager invokes this helper automatically before retrying. Files protected by ignore rules are not claimed to bypass those rules.

**Recommended fix:** Replace blanket staging with controlled checkpointing and secret checks, or preserve the dirty worktree without automatically committing every file. Do not rely on prompt instructions to constrain a runtime-owned Git command.

**Regression check:** A retry preserves implementation progress without adding an unrelated untracked private file to Git history.

Sources: [checkpoint helper][checkpoint-helper], [automatic retry call][checkpoint-call].

## 03. Cleanup can remove a worktree before Codex actually exits

**Trigger and impact:** The Codex adapter emits an `exit` event immediately on abort, while process shutdown and the delayed forced kill are still pending. The manager can settle the run and allow worktree retirement before the child has actually terminated. Checkout removal or replacement work can therefore overlap with a process still performing I/O.

**Observed:** A fake Codex process remained alive and kept writing after the adapter reported exit. Through the actual ticket delete endpoint, the request returned HTTP 200 and the checkout was removed while that process was still alive and continued writing. The process was subsequently killed by the existing grace timer.

**Recommended fix:** Distinguish “stop requested” from “process exited.” Wait for actual termination, with bounded escalation and appropriate descendant-process handling, before releasing ownership or permitting cleanup.

**Regression check:** An agent that delays shutdown cannot outlive a successful cleanup response or overlap with a replacement run in the same checkout.

Sources: [Codex abort handling][codex-abort], [stop-and-wait contract][stop-run], [delete and retirement][delete-route].

## 04. A mention can launch an agent after cancellation succeeds

**Trigger and impact:** Mention handling checks ticket state before awaiting checkout preparation, then starts the agent using the earlier ticket snapshot. If the earlier state was `in_progress`, the subsequent transition guard does not revalidate it. A cancellation during preparation can therefore leave a Cancelled ticket with a newly running agent.

**Observed:** On a stalled In Progress ticket with no active agent, a developer mention was submitted and cancellation completed during checkout preparation. Cancellation returned HTTP 200. The mention returned HTTP 201, the ticket remained Cancelled, and an agent started afterward.

**Recommended fix:** Serialize start and cancellation decisions per ticket. Re-read and validate current state immediately before spawning, and invalidate pending starts when cancellation or deletion wins.

**Regression check:** Cancelling during mention preparation prevents a subsequent spawn and leaves no running agent behind the Cancelled card.

Sources: [mention preparation][mention-prepare], [spawn using the earlier snapshot][mention-spawn], [conditional transition][mention-transition].

## 05. Review can accept verification from an earlier run

**Trigger and impact:** The status endpoint supplies the ticket's entire comment history to `reviewEvidence`. The gate finds the latest done comment without associating it with the current run or code revision. After a send-back or new attempt, old verification can satisfy a fresh Review request even when the current work has not been verified.

**Observed:** The actual gate returned `{ ok: true }` for a history containing an earlier done comment with a verification command, followed by a send-back comment and a newer blocker stating that required verification could not run. This was a gate-function reproduction; the endpoint's use of all ticket comments was confirmed in source.

**Recommended fix:** Associate completion evidence with the active run and relevant code revision. An earlier attempt's comment should not independently establish that changed work was verified.

**Regression check:** Sending a ticket back invalidates its previous completion evidence for the new run; fresh evidence is required before that run can report Review.

Sources: [verification gate][verification-gate], [status endpoint][status-evidence].

## 06. The Changes view can omit earlier ticket work

**Trigger and impact:** Each run captures a diff from its own starting HEAD. The ticket diff endpoint returns only the latest run with a nonempty stored diff. After retries, resumed work, or follow-up changes, that patch can exclude changes committed by earlier runs. A person may review only part of the ticket, particularly when no PR is available.

**Evidence:** Source tracing confirms that the manager captures from `active.startHead`, the database selects one latest nonempty run diff, and the ticket endpoint renders that stored patch. No separate end-to-end reproduction was performed for this finding.

**Recommended fix:** Show the cumulative ticket diff against its recorded base, while offering per-run patches separately. Preserve a full review snapshot when the checkout is retired.

**Regression check:** Changes to different files in two successive runs remain visible together in the ticket's overall Changes view.

Sources: [per-run capture][diff-capture], [latest-run selection][diff-selection], [ticket diff endpoint][diff-endpoint].

## 07. Concurrent starts can exceed the configured agent limit

**Trigger and impact:** Direct starts check capacity before asynchronous checkout preparation, without reserving a slot. Multiple requests can pass the same check and then each launch an agent. This can exceed the person's resource and spending limit. The serialized queue allocator does not serialize these direct starts.

**Observed:** With the cap set to two and one agent active, two simultaneous direct-start requests both returned HTTP 200, resulting in three active agents.

**Recommended fix:** Use one atomic capacity-reservation mechanism across queued starts, direct starts, mentions, recovery, and conflict repairs. Release a reservation when preparation or spawning fails.

**Regression check:** Concurrent requests across start paths never produce more active agents than the configured cap.

Source: [capacity check before checkout preparation][start-capacity].

## 08. Detailed run traces are not durable in the board

**Trigger and impact:** Normalized tool actions and their captured error output live in the manager's in-memory status. Finishing a run persists its state, summary error, diff, and usage, but not those actions. A retry replaces the displayed status, and a restart cannot reconstruct the detailed board trace. This makes the original failure harder for a person or a recovery agent to diagnose.

**Evidence:** Source inspection of run persistence and restart reconstruction. Harness session files may still contain raw history; the finding concerns the board's normalized, inspectable trace, not the loss of every diagnostic record.

**Recommended fix:** Persist a bounded, credential-redacted trace per run and expose previous attempts in the ticket UI. Make relevant failure evidence available to recovery runs.

**Regression check:** A failed tool's diagnostic remains inspectable after a retry and a server restart.

Sources: [run persistence][run-persistence], [restart status reconstruction][restart-status].

## 09. The planner lacks access to existing-ticket details

**Trigger and impact:** Board context provides ticket IDs, titles, and states. It does not provide their acceptance criteria, blockers, comments, or run outcomes, and there is no dedicated read-only ticket lookup in the planner toolset. For work not already described in the current conversation, this limits overlap detection, accurate follow-up planning, and diagnosis of blocked work. Better wording alone does not supply the missing evidence.

**Evidence:** Source inspection of board-context construction and rendering. Earlier conversation text can contain additional detail; the finding concerns reliable access to the underlying ticket record.

**Recommended fix:** Add a read-only lookup for a selected ticket with bounded specification, recent comments, and run outcomes. Retrieve detail on demand rather than putting every ticket's full history into every planning turn.

**Regression check:** A planner can obtain an existing ticket's acceptance and observed blocker without the person copying them into the chat.

Sources: [board-context construction][board-context], [planner board rendering][board-rendering].

## Recommended order

1. Fix branch ownership, unsafe checkpoint staging, and process termination before cleanup: findings 01–03 affect stored work or private data.
2. Close the cancellation race and bind Review evidence to current work: findings 04–05.
3. Restore complete review visibility and enforce a shared concurrency cap: findings 06–07.
4. Add durable diagnostics and on-demand planner ticket context: findings 08–09.

Keep ownership of each fix bounded and add a focused regression before considering it resolved.

## Related fixes already completed

[PR #143](https://github.com/malshaer03/zelio/pull/143), included in the reviewed revision, addressed the earlier publishing/status-reporting issue:

- Committed, complete, verified work can explicitly report Review when only publishing fails, with the failure and recovery steps recorded.
- Retry exhaustion describes missing status instead of automatically diagnosing an oversized task.
- Planner and developer instructions now distinguish implementation, verification, publishing, and explicit status reporting.

Those changes are context, not additional open findings. The nine items above identify remaining runtime, evidence, review, and context gaps.

[branch-selection]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/run/worktree.ts#L234
[branch-reuse]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/run/worktree.ts#L280
[branch-retirement]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/run/worktree.ts#L391
[checkpoint-helper]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/run/diff.ts#L104
[checkpoint-call]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/run/manager.ts#L1059
[codex-abort]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/run/codex-runtime.ts#L186
[stop-run]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/server/app.ts#L1439
[delete-route]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/server/app.ts#L1453
[mention-prepare]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/server/app.ts#L775
[mention-spawn]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/server/app.ts#L809
[mention-transition]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/server/app.ts#L824
[verification-gate]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/db/lifecycle.ts#L123
[status-evidence]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/server/app.ts#L1110
[diff-capture]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/run/manager.ts#L910
[diff-selection]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/db/db.ts#L1496
[diff-endpoint]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/server/app.ts#L1464
[start-capacity]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/server/app.ts#L2202
[run-persistence]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/run/manager.ts#L726
[restart-status]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/run/manager.ts#L300
[board-context]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/server/app.ts#L1912
[board-rendering]: https://github.com/malshaer03/zelio/blob/bea7b665eff260113e1bf60fafd1b6193efc79bf/src/orchestrator/runtime.ts#L431
