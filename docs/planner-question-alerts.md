# Planner question delivery result

The board sends a tunnel frame with `t: "nudge"`, `kind: "planner-question"`,
`id` (an opaque request identifier), `conversationId` and `at`. No question text
or task description is sent.

The cloud must reply on the same board socket after checking paired devices,
enabled push subscriptions and VAPID configuration and attempting push:

```json
{ "t": "nudge-result", "id": "planner-1", "accepted": 1, "failed": 0 }
```

`accepted` counts successful push-service responses, not proof that a person
saw a notification. `failed` counts rejected or failed push attempts, including
expired subscriptions. Both counts must be nonnegative integers. No enabled
subscriptions or missing VAPID keys yields zero accepted; a cloud exception may
also include `error`. The response must echo the request's `id`.

The board returns success only for at least one accepted push with no failures
or error. Missing acknowledgements time out after ten seconds. Disconnection,
invalid results, no enabled devices and push failures all produce an unavailable
alert in Zelio while leaving the planner question usable.

The companion cloud PRs, malshaer03/zelio-cloud#6 and #7, are merged. Inspection
of the cloud default branch on 2026-11-13 confirms commit
`6507c79541a9afd15fc180b0dca5eada450376a8` implements this acknowledgement.
`answerPlannerQuestion` awaits `sendNudges`, returns accepted and failed counts,
and replies on the requesting socket. Exceptions produce an error result.
The earlier missing-acknowledgement blocker is resolved in the cloud source.

The local tests cover App → board endpoint → tunnel → simulated cloud result,
including push-service acceptance, failures, and missing acknowledgements.
They assert the resulting HTTP status, the Zelio notification, and a visible
warning on failure. These tests do not establish live phone delivery.

Complete live verification requires a running board using this implementation
and an enabled paired phone. This remains a required, incomplete acceptance
check; the request to open a PR does not establish live delivery.

On the review follow-up on 2026-11-13, the observed results were:

- A board is listening at `http://127.0.0.1:7400`, the run's `ZELIO_BOARD_URL`.
- Requests to `/api/version` and `/api/tickets/T-2974788d` using the provided
  ticket token both returned HTTP 401 with `bad or missing token`. This token
  supports ticket reporting but does not grant local board API access.
- Computer-use discovery returned no browsers and reported `The browser access
  host is unavailable`. Native inspection of the running Dia browser timed out.
- Ticket attachments could not be inspected through the authenticated API.
  No live planner question was triggered and no phone receipt was observed.

Verification is blocked on access to a running board using these changes and
its existing enabled paired phone, including a way to observe or confirm receipt
on that phone. Access and receipt confirmation have been requested from the
person. No pairing or subscription changes were made, and no successful live
phone delivery is claimed.

On the subsequent unblock request, the developer resumed and reran all three
ticket test files (`new-task-close`, `push-nudge`, and `auto-mode-app`): 33 tests
passed. `pnpm fmt` and `pnpm check` also passed. Computer-use discovery still
reported `The browser access host is unavailable`, and this ticket worktree has
no `.zelio` runtime directory or board credentials. The implementation and
automated checks are ready; observing the required live phone alert still needs
the running board and phone access described above. No acceptance or out-of-scope
requirement was waived by the unblock request.
