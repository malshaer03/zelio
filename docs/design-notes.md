# Board and review — design notes

Written 2026-11-02, after `review-notes.md`. That document reviewed the idea against the code; this one records the design conversation that followed it. It is a set of decisions with their reasoning attached, so the reasoning can be attacked instead of the conclusions having to be rediscovered.

The spine, in three sentences: **Review is the product surface, not a column you scan.** Trust comes from facts the board can compute — size, scope drift, missing tests, check exit codes — and models are used only where a fact cannot be computed. The ticket stays the unit of trust, but the ceremony around it scales with risk rather than being identical for every card.

## 1. Review is the landing surface

**Decision.** Review becomes a first-class view: a queue of cards waiting on a person, oldest first, keyboard-driven, with approve and send back available without leaving it. The board stays for context. A separate Activity feed is dropped, and its useful parts (run history, cost) move onto the card.

**Why.** Asked what gets opened first after an hour away, the answer was Review, not the board. That decides it: whatever is checked first is the product.

**Notes.** The empty state is good news and should look like good news rather than an error. The count is the notification. This also sharpens the case for review-notes.md finding #1: the one screen a person looks at is the one a stalled run never reaches, so a card that dies in progress is invisible exactly where it would be noticed.

**Open.** Does the inbox replace the board as the landing view, with the board demoted to a tab?

## 2. Settle a row without opening a diff

**Decision.** Four waiting cards are four rows on one screen, each showing intent, files touched versus predicted, size, tests touched, and check state. Opening the diff is an explicit click, not the entry fee. Green rows can be merged in one action, with every card named in the confirmation.

**Why.** The expensive part of review is loading a new context per card, and that cost does not shrink with card size. A batch of one costs a fraction of a batch of four.

**Notes.** This is where the design has to hold the line: speed makes people stop reading, and eventually one cheap row is subtly wrong. The cheap lane has to be earned by verifiable facts, never by a model's green light.

**Open.** How many cards would be merged without opening the diff, and what would have to be true for that to feel safe?

## 3. Two lanes, assigned by evidence

**Decision.** Cheap lane and deep lane, decided by the board: files under sensitive paths, size over budget, source changed with no test, or an agent decision recorded inside the run. Everything else is a row.

**Why.** Review attention should be proportional to consequence. The one thing only a person can judge is direction — "this is not what I asked for" — so the deep lane exists for that and the cheap lane exists to stop it being diluted.

## 4. The brief, written by the author

**Decision.** The ticket carries a three-field summary written by the agent that did the work: **What changed** in two sentences, **Worth a look** (one to three pointers), **Not done** (what it deliberately left out). The PR body is generated from it at settle, so there is one author and two renderings.

**Why.** The stated pain was shuttling between `gh pr` and the board: the board has the record, GitHub has the readable part. The author knows why; a reviewer would be guessing. And "Not done" is the field people always end up asking for and agents never volunteer.

**Notes.** If the agent writes nothing, assemble a header from facts and say plainly that the summary is missing — a missing summary should look missing, not look like a small diff.

## 5. The brief is navigation, not prose

**Decision.** Every "worth a look" pointer names a file and a line, and clicking it jumps to that hunk.

**Why.** Reading order becomes: skim three lines, click the two that matter, decide. The person never opens a wall of diff to find out whether they need to.

## 6. Size budget

**Decision.** A profile declares a budget in lines and files. Over it, **Send back** becomes the primary action and Approve is demoted, with the note drafted from the facts ("622 lines, 14 files, 3 predicted, no tests"). The budget is also stated to the coding agent up front, with the counterweight: do not drop an acceptance criterion to fit — stop and report blocked with a proposed split.

**Why.** Oversize is a planning failure, and it is computable, so it needs no opinion. Telling the agent up front turns a bloated ticket into a card proposing a split, which is the supervision model working rather than a review being done.

**Notes.** Repeated oversize on cards from one plan is a plan-quality signal, which answers PLAN.md open question #4 without anyone having to notice it manually.

**Open.** Is the number total lines changed, or files touched?

## 7. Reading a diff

**Decision.** Noise collapsed by default (lockfiles, snapshots, generated, whitespace-only, pure moves), counts kept visible, each file grouped under a one-line description, hunks expanded on demand.

**Why.** A large diff should read as a warning rather than a wall.

## 8. Round trips, bounded and counted

**Decision.** A review comment does one of two things. It asks a question — the card stays in Review and the agent answers once. Or it instructs — the card moves to In Progress, the agent re-prompts in the same worktree with the comment as the instruction, and the diff that comes back is linked to the comment that caused it. After three send-backs on one ticket, the card stops and says the ticket is the problem, not the agent.

**Why.** The PM-like feeling people want comes from certainty, not from free text: comment, see "working on your note", get a compact reply, see the diff again. What PLAN.md bans is an unresolved thread that becomes the record — not a bounded instruction with a payload.

**Notes.** The risk is real: a comment box invites a person to spend the day writing instructions to agents, which is the "longer and longer prompts" failure the README opens with. The antidote is spec quality, not a better comment box.

**Awareness.** An agent does not know that it went wrong, and after the run there is nothing for it to know with: reporting review stops the process. Its knowledge is exactly the contents of its next prompt, so the design question is not whether the agent knows but what the send-back carries. It should carry a briefing rather than a nudge — the person's note, whatever the board flagged (over budget, no test, failed check), and what changed since the previous round.

Mid-run is the harder half, and it should not depend on the agent noticing. Self-detection fails silently, and the agent that is drifting is the least likely to report it. The compensation is deterministic: the check runner runs while the agent works, a failing check lands on the timeline as it happens, and the prompt says fix it or report blocked. That converts awareness into an observed fact rather than a hope. The only channel allowed to interrupt an agent mid-run stays the `decision` blocker — it asks, the person answers, it resumes. Everything else waits for review.

**Open.** How many round trips before it is better to rewrite the ticket than keep commenting? And does round N's prompt include the agent's earlier attempts, or a clean brief with only the note?

## 9. Profiles: tuning as checks, not as workflow

**Decision.** A profile is a harness, a model, a system prompt, a named checklist, and a size budget. Checklists are lines of text plus optional commands. There is no workflow builder, no conditions, no arrows: a person defines what done means, and the board's four columns stay fixed. Agent-declared Verify checks and profile-declared checks share one runner — allowlist, timeout, read-only, exit code recorded on the ticket. Ship three opinionated profiles and make them editable in place.

**Why.** Both examples that motivated tunability — "some want a headless browser test", "some want a code review with specific points" — collapse into checks. They are falsifiable, cheap, and reuse machinery that already exists in the plan for `needs_human`.

**Storage.** The SQLite file is right for a solo tool: no sync story to design, and edits write to `.zelio/`, which is already gitignored. Two consequences to handle: `reset()` currently deletes tickets, comments, runs and the conversation, so the split matters — **clear board** keeps config, **factory reset** does not. And tickets store `profile` as a bare string, so snapshot harness, model and checklist onto `agent_runs` when a run starts; history should not rot because config moved on. Add a JSON export in the shape a repo file would take, so moving to git later is a copy rather than a redesign.

## 10. The orchestrator leads with a recommendation

**Decision.** When asked for something, lead with one recommended option, why it is recommended, what it costs, and the alternative — rather than a neutral menu of two or three equals.

**Why.** The orchestrator is a strong model, and a defended default is far easier to decide on than a menu. People trust recommendations, and trust is what makes a decision cheap.

**Guard.** This is in tension with PLAN.md §3: "propose 2–3 options with real tradeoffs, never one confident recommendation… on a fresh repo that's preference wearing a lab coat." Both can hold. A recommendation is allowed when it names its evidence; when the evidence is thin — a fresh repo, an unindexed area, a question about taste — the orchestrator says what is missing instead of performing confidence. The difference between advice and a lab coat is whether the evidence is on the table.

**Notes.** An override is information: record it as a decision comment, so the orchestrator accumulates this repo's taste instead of re-litigating it every plan.

**Open.** Does the recommendation belong in the panel conversation, or on the confirmation modal where the decision actually happens? Probably both, and the modal one is the one that matters.

## 11. Card chrome

**Decision.** Tabs follow the moment, not the ticket. The same card in two states is answering two different questions, so it gets two different tab sets — and never more than three tabs in either.

Above them, one **pinned strip** carries the facts and the single action: whether this card needs a person. The three-dot menu holds named settings (checklist, budget, reviewer) and an "apply to profile" action; it never holds a free-text prompt field.

| State           | Strip, left                                                                      | Strip, right                                 |
| --------------- | -------------------------------------------------------------------------------- | -------------------------------------------- |
| **In progress** | `Running · attempt 1 of 2 · 4m` / `No status reported` / `Needs you: <one line>` | **Cancel** / **Move to review** / **Verify** |
| **Review**      | `criteria 3/3 · checks pass · 84 lines / 2 files (budget 150) · +1 test`         | **Approve** **Send back**                    |

| State           | Tabs                                                                       |
| --------------- | -------------------------------------------------------------------------- |
| **In progress** | **Activity** (default) · **Change** (live) · **Spec** — output as a drawer |
| **Review**      | **Brief** (default) · **Diff** · **Activity**                              |

Terminal output is a drawer rather than a peer tab. For a task ticket the Diff slot renders the artifact instead.

**Why.** Watching agents is the behaviour this product exists to replace, so the terminal must not be one click from being the default. The spec has to be read-only during a run: the agent is executing a document, and editing it mid-flight means no diff will make sense afterwards. Snapshotting the spec per run also removes most of the reason to look at the terminal, since the person can see the exact prompt instead of inferring it from output. A per-ticket prompt field is where the product leaks: tune three cards by hand and the orchestrator's specs stop meaning anything.

**Notes.** Tab priority is state-dependent. Trouble while running surfaces through the timeline — a `blocker` or `decision` comment, or silence measured in minutes — not through output. Trouble after the fact surfaces in Brief and Diff.

**Rules that keep the tab bar from growing.**

1. **Three tabs, in both states.** A fourth candidate is either a fact (the strip), an action (the strip), or a profile setting.
2. **The default tab answers the state's question.** Activity while running ("is it alive?"), Brief while reviewing ("what am I approving?"). The detail is one click; the answer is zero.
3. **Delete a tab whose content the strip fully summarises.** That is what kills "Checks", "Status" and "Metadata" before they are built.
4. **Never nested.** No tab inside a tab; the diff's file list is a list, not a second tab bar.
5. **`1`/`2`/`3` switch, `Enter` fires the strip's action** — the same keyboard logic as the review inbox.
6. **No chat tab, no prompt tab, no terminal tab.** §13 already bans the first two.

The strip is facts only — nothing a model wrote — and it is where a failing fact demotes the action (§6 already demotes Approve for an over-budget card). On a phone, the card is the strip and Activity; Brief at a push, Diff never (§16).

**Rule of thumb.** If you would want the setting on the next ticket too, it belongs in the profile. The three-dot menu should offer "apply to profile" so that choice is one click and explicit.

## 12. Sidebar

**Decision.** A collapsible icon rail: Board, Review, Agents, Workflow, Repo, Settings. Worktrees live under Settings. No list of agents.

**Why.** Four columns plus the orchestrator panel is already wide, so a permanent 240px sidebar costs review space. And nothing idles in this design, so an agents-online list would be a list of zeros.

## 13. Explicitly not building

- Workflow state machines, conditional transitions, or any user-authored graph.
- Free-text prompt fields per ticket.
- Open-ended comment threads that never change card state.
- An agent roster or dashboard of idle agents.
- Automatic merging, at any trust level.
- A mandatory reviewer-agent gate before Review. A critic is allowed; a gate is not.

## 14. Sequencing

Unchanged from `review-notes.md`, and the decisions above do not move it:

1. The stalled run — a card that ends without a status report must not sit in progress.
2. Approve, merge and send back — the loop has to close before any of this can be measured.
3. The check runner — one runner serves Verify, profile checklists and the review verdict strip.
4. Profiles and budgets.
5. Orchestrator recommendation polish, once there is a dogfood log to tune against.

The reason this ordering survives the design work is that everything interesting in this document assumes a closed loop. A review inbox with nothing to merge is furniture.

## 15. The authority rule — the board never leaves the machine

**Decision.** Authority and presence are different things. **Authority** is who may decide what is true: the machine that owns the repo, always and only. **Presence** is where a copy exists: the phone's cache, a push payload, a screenshot. Presence is allowed as long as it is labelled with its age and can never act. So: the board writes status only on the machine that owns the repo. Everything else reads, or asks.

**Why.** Sync would give the phone its own copy of the board, which is a second source of truth for the one thing `PLAN.md` §1 says can never lie. A phone confidently showing `In Progress` for a run that settled twenty minutes ago is exactly the failure the product exists to delete — now invisible, because the phone looks certain. The rule is also structural rather than taste: **`done` is a git commit in a local repo**, and no cloud can observe that. Merge authority is anchored to where the work physically is.

**Forbids.**

- Cloud writes to ticket state. The relay may queue an _intent_; the local server accepts or refuses it.
- Offline mutations, and optimistic UI. A queued action renders greyed — "waiting for your desktop".
- A second database. Not D1, not IndexedDB-as-board, not a JSON mirror.
- Last-write-wins anywhere. LWW presumes multiple writers, which this rule outlaws.
- State-bearing push payloads. Send "T-12 needs you", never "T-12 done".

**Notes.** The test to put in the PR template: _with a stale connection, can I make the board say anything that is not true on disk?_ If yes, it is a bug, not a feature request.

The cost is accepted explicitly: if the machine dies there is no truth. That makes one distinction load-bearing — **backup is not sync.** A one-way, append-only, encrypted snapshot of `.zelio/`, read only on an explicit restore, carries no authority and is compatible with this section.

## 16. What the phone is for

**Decision.** The phone is the pager and the unblock console, not a pocket kanban. It reads the board, reads a ticket, answers a `decision`, clicks **Verify**, and sends back. It does not merge, assign, or start.

| Touchpoint                         | On a phone                                                     |
| ---------------------------------- | -------------------------------------------------------------- |
| Read the board                     | Yes                                                            |
| Read a ticket                      | Yes                                                            |
| Answer a `decision`                | Yes                                                            |
| `needs_human`: steps, then Verify  | **Best case** — you are at the console with the value to paste |
| Read a spec, tweak a line, confirm | Marginal: reading fine, editing painful                        |
| Review a diff                      | Bad. Small diffs yes; anything real, no                        |
| Approve and merge                  | **No.** A half-read merge is how people stop trusting the tool |

**Why.** `needs_human` is the one task that is genuinely better on a phone: you are away from the desk, in someone else's console, with a redirect URI to paste and a box to tick. Merging is the opposite, and "the human merges" is only worth anything if the human read it.

**Notes.** Bounded on purpose. A phone that can merge becomes the default review device, and the diff is the one thing that does not survive a small screen.

## 17. The pipe: our Worker, not `cloudflared`

**Decision.** No second binary to install. `zelio` dials **out** to `wss://…/t/<boardId>`; a Durable Object keyed by board holds the socket; remote HTTP is forwarded down it as correlated frames.

```text
→ {id, t:"req",   method, path, headers, body}
← {id, t:"head",  status, headers}
← {id, t:"chunk", data}      … ~64KB each
← {id, t:"end"}
```

**Why.** `cloudflared` is one more thing to install, one more daemon to trust, and one more support surface in front of the install story `npx zelio`. Outbound-only means no open ports and no public IP, and the same socket is the heartbeat the dead-man's switch needs. The pattern is not novel — `wrangler dev --remote` forwards edge requests to a local process the same way.

**Notes.** Two constraints belong in the protocol rather than being discovered:

- **Per-message size caps.** Diffs exceed one frame, so chunking ships in the first version instead of being added when a diff breaks it.
- **Long-lived streams keep the Durable Object awake.** The phone socket uses the WebSocket **hibernation** API and carries only content-free revision ticks. A visible phone also polls the DO's `/api/rev` every 30s, backing off to 60s after five quiet minutes, so a missed tick costs nothing and a dead socket is still visible.

A dropped socket is not silent: the DO answers `503 mac_offline` with `lastSeen`, the SPA keeps the last snapshot and shows a persistent banner, and writes are disabled. The Mac reconnects with backoff. Nothing reconciles, because nothing was stored.

**Decided.** The board is identified by an HttpOnly, SameSite=Strict session cookie. The SPA stays at `/` and calls absolute `/api/...`; there is no `/b/<id>` prefix and no second phone UI.

## 18. Pairing and devices

**Decision.** A QR code pairs; it does not sync. One-time 128-bit nonce, ten-minute TTL, carried in the URL **fragment** so it never reaches the relay's logs. The phone exchanges it for a random per-device token; the DO stores only the token's SHA-256 hash and returns the token as an HttpOnly, SameSite=Strict cookie. The token never appears in a URL or in JavaScript.

**Why.** The cookie is not readable by script, survives a reload, and is scoped to the Worker origin. Storing only the hash means a dump of the DO cannot be replayed as a session. Per-device rows make revocation one phone at a time instead of rotating a global secret.

**Notes.** The Mac keeps a devices list — id, created, last used — and revoking deletes that device's hash in the DO; the next request is refused. A stolen phone can make requests through the Mac's method+route allowlist, not run a shell. Several repos mean several boards and several tunnels, so a board switcher is still a later problem.

## 19. Push, and what the relay may do

**Decision.** Push is the one job the relay does alone, because the whole point is reaching you when the Mac will not. The Mac sends a minimal, signed event on `needs_human` and `Review`; the relay fans out Web Push.

|       | Holds                                      | May decide            |
| ----- | ------------------------------------------ | --------------------- |
| Mac   | repo, `.zelio/`, worktrees, device list    | everything            |
| Relay | board→socket map, subscriptions, heartbeat | routing and push only |
| Phone | non-extractable key, one stale snapshot    | nothing               |

**Why.** The relay is independently authenticated from the app: the phone proves itself with a key the relay never sees, and the Mac authenticates the socket with a key the phone never sees. A compromised relay can lie about reachability; it cannot act as your Mac, because it holds no credential your Mac would accept. That is a stronger claim than "Cloudflare terminates TLS", and the README should state the one it can actually keep.

**Notes.** iOS delivers Web Push only to a home-screen-installed PWA, so the pairing flow has to end in "Add to Home Screen", not a bookmark. Payloads stay state-free (§15). The heartbeat doubles as a dead-man's switch — a box that goes quiet mid-run is a stall the board cannot see.

**Open.** Does the relay forward ciphered frames only, with phone and Mac doing ECDH so the ticket channel is unreadable to the relay? The frame envelope makes that a later layer rather than a rewrite, so ship on TLS and say so plainly.

## 20. Mobile: not building, and when

**Not building.** Offline mutations. Merging from the phone. Two-way state sync, CRDT or otherwise. A D1 copy of the board. A `cloudflared` dependency. Hosted execution, at any price: it makes "your machine, your keys" false and, worse, it sells throughput in a product whose bottleneck is review. Optimistic UI. State-bearing notifications.

**When.** After the loop closes, not before.

1. **Split the auth surface** — name the _human verbs_ (read, comment, answer, verify, send back) as their own routes with a scope, so the tunnel later exposes them and nothing else. An afternoon now, a refactor in three weeks.
2. **The relay** — cheap, and it makes the M7 dogfood real: a blocker that lands while you are away should be visible.
3. **Pairing and the PWA shell** — the React app reused, a service worker, a remote base URL.
4. **E2E frames** — only if teams ask.

Nothing here moves earlier because an unclosed loop has nothing to notify you about.

## 21. A stall retries itself, twice

**Decision.** A run that ends without moving its ticket is retried in the same worktree, once. The card stays `in_progress` **and says which attempt it is on**. After two attempts the ticket becomes a `decision` blocker that names the ticket as the likely problem. If several tickets stall within a few minutes, retrying stops board-wide, because the harness is the problem rather than the tickets.

**Why.** Reporting a stall is honest, but it is still a card that needs a person for something a machine could have finished. Retrying keeps the invariant _true_ instead of _visible_: while an attempt is genuinely running, `in_progress` is a fact.

The retry has to differ from the first attempt or it is just paying twice. Two things change: the worktree keeps its commits (so the work is not lost) and the prompt says this is a retry and to inspect what is already there. Context exhaustion is the usual cause of a stall, and a fresh process is the one thing a second attempt genuinely has that the first did not.

**Numbers, and why they are in the product.** Two attempts, not three: a ticket that runs out of room twice will do it a third time. The breaker is three stalls in ten minutes, because a broken key or a downed provider fails every ticket identically. "A couple of retries" is where cost becomes invisible — spend multiplies with retries while review bandwidth does not — so the budget belongs in the profile beside the size budget, and defaults to one retry.

**Notes.** Attempts must be visible on the card (`attempt 2 of 2`), or the retry is a lie of the quieter kind: the person thinks a ticket is being worked on once when it has already failed. Each attempt gets its own `agent_runs` row with an `attempt` number, and uncommitted work is committed as a `wip:` commit before respawning, so no diff is ever lost to a retry.

**A restart is not a retry.** A run killed by the board restarting, or by the laptop lid closing, has not failed at anything, so it must not spend an attempt and must not be briefed again. Each run carries a harness **session id**: a fresh run seeds it with its own row id, and a restart reopens that session and continues the conversation in the same worktree. The card keeps its attempt number, the agent keeps what it already read and changed, and the checks it already ran are not run again. Only a row with no session to reopen — one written before sessions existed, or an attempt that has used its resumes — falls back to the cold next attempt and the `wip:` commit described above. The cap is three resumes per attempt, carried on the row: a machine that sleeps every few minutes must not keep one run alive forever, and past that the two-attempt budget and the person take over.

**Tension, named.** §15 said not to invent a blocker for a stall, on the grounds that `blocked` promises a stated obstacle and a Verify path. Escalation here is not that: after two attempts the obstacle is stated (the ticket does not fit in a run) and the unblock is real (split it, or send it back narrower). What is still refused is blocking a stall that could still be retried.

**Open.** Does a retry count as a send-back for §8's three-round-trips rule, or is it a separate signal? Both mean "the ticket is the problem", so one counter with two causes is probably right, and merging them after the fact is cheaper than deciding now.

## 22. What the agent is doing: a trace, not a tail

**Decision.** A running ticket shows a bounded **activity trace** instead of terminal output. One row per tool call — the semantic label, how long it took, and whether it worked. The live row shimmers; finished rows are still. Raw output is kept only under a **failed** step, where it expands in place.

```
◐ Running pnpm test                        12s
✓ Edited src/db/db.ts                       3s
✓ Read src/run/manager.ts                   1s
✓ Searching the repo for "ensureColumn"     1s
✗ Running pnpm exec vitest run              8s   ⌄ expands to the failing output
── Attempt 2 of 2 ────────────────────────────
✓ Read src/db/db.ts                         1s
```

**Why.** A tail is three failures at once: it has no semantics (a test passing and a stack trace look alike until read), it is unbounded (no beginning, no end, no count), and it is _watching_, which §11 names as the behaviour this product replaces. The trace is the same information the person actually wants — what it did, in order, and what broke — rendered as claims rather than as text.

Nothing needs computing for this. `tool_execution_start` already carries the tool and its arguments, which is what `toolLabel` turns into "Reading src/db/db.ts", and `tool_execution_end` already carries `isError`. The data has existed since M3b; only the rendering was wrong.

**One vocabulary for two agents.** The row, its icon and the shimmer are the planner panel's (`StatusIcon`, `toolLabel`, the `MIN_DWELL_MS` throttle), lifted into a shared component so the planner and the worker look like the same kind of thing. That lift is now whole: `turn-line.tsx` owns the live line and the collapsible `ActionList`, and `src/run/actions.ts` owns the shape and the rules both runtimes accumulate under. The planner's turn carries its trace on `TurnStatus.actions`; a worker's run carries the same rows on `RunStatus.actions`. One component renders the new-task wizard, the panel and the ticket's run, because "what did it do, and what broke" is one question whoever is asking.

**Collapsible, not a tail.** The list is open by default and folds to a summary that names the newest call — the image's "Running commands · Wait through another failed beat". Each row splits the tool from its subject (`Bash · pnpm test`, `Read · src/db/db.ts`) and states its own condition (`Running`, a duration, `Failed`, `Cancelled`). Only a failed row has anything to expand: the tail of its output, clipped, sitting under the row that produced it. A row the process was still running when it died is closed as failed or cancelled rather than left spinning; the run's end is a fact about the call too.

**Two things this is not.** It is not the model's reasoning: the harness emits prose and tool events, not a thinking stream, so what can be shown is the tools that ran, which is also the part a person can act on — "it has read four files and not run a test". And it is not yet §22's trace as a record: both traces are bounded to the last twelve rows and die with the process, while the card's attempt-divided history still has to be built on `agent_runs`.

**The one silent stretch is the map build.** `ensureIndex` runs before the harness exists, so there is no event to report from; on a first run that was a minute of `Thinking` that looked like nothing at all. The turn now says `Indexing the repo` for exactly as long as a build is really running, including when it joins one already in flight. Three differences are deliberate:

|           | Planner turn                     | Worker run                               |
| --------- | -------------------------------- | ---------------------------------------- |
| Lifetime  | vanishes when the turn ends      | **is the record**; persists on the card  |
| Length    | bounded: last 12, dies with turn | bounded: last 12, on the live status     |
| Structure | flat                             | flat; **attempt dividers** still to come |

The dwell throttle matters more here than in the panel: six fast reads would otherwise flash six labels in two seconds, which reads as chaos rather than progress.

**Silence is a fact, not a phase.** `Thinking` stays for the gap between tool calls. What the strip adds is elapsed time, so `Thinking · 4m` goes amber on its own. No new state is invented: §11 already said trouble while running surfaces as "silence measured in minutes", and this is where that sentence becomes a screen.

**Supersedes** the output drawer in §11. Output stops being a surface at all and becomes evidence attached to the step that failed, which is the only place it was ever load-bearing.

**Not building.** Streaming assistant prose, auto-follow or scroll lock, log levels and colours, token counts, expanding a _successful_ step (there is nothing under it a person needs), and any "Runs" tab — the trace is the run.

**Notes.** The trace rides the status event each runtime already publishes, so there is no second stream and no polling window: `RunManager` and the planner's `runHarness` both call the same `startAction` / `finishAction` helpers, and the web client parses one `readActions` shape. The card and strip use the same line as the planner; the tail is now fallback data, not a surface.

**Open.** Does a failed step keep its output forever, or only until the diff lands and Review becomes the place to look?

## 23. Capture is a wizard, and it stays open

**Decision.** The new-task dialog is a conversation held in one place, driven by the planner: describe the task in one box → answer its questions one screen at a time (click an option, or type your own) with **Back** and **Next** → read the card it wrote, every field editable → **Confirm** or **Discard**. The dialog stays open for all of it.

**Why.** Capture used to be one line that closed the modal on Enter and moved the person to the side panel, which is where the questions then arrived. One thought, two surfaces, and a hop in between — the dialog is the place the person said what they wanted, so it is the place to finish the sentence. The 120-character cap was the same mistake in miniature: it is a title's cap, and a person with a paragraph of intent had to compress it or lose it, so the box now takes a message (4000, one cap shared by the box and the route).

**Notes.**

- **Its own conversation.** The wizard's turns run in a conversation of their own — `conversations.kind = 'task'` — never the board's active chat. Drafting a ticket is not a conversation with the orchestrator, so the questions the person answers must not appear in the panel's transcript, and the panel's draft must not be half-written by a wizard. `activeConversation()` reads `kind = 'panel'`, so a session can never become the chat on screen, however recently it was touched. The row is kept afterwards: it is the record of why the ticket exists. A first turn that fails deletes its own row, because the client never received the id and nothing could ever address, show or close it.
- **One turn per round, not per question.** Three clicked answers are one message, and the reviewer's answers ride along as structured `PlanAnswer`s so the card records `person chose …` rather than trusting the model to remember.
- **Two rounds, then the card.** A third round is a ticket problem (§3 already says a card with more than two flags is the problem, not the question set).
- **"Not sure" is a payload.** Sending `no preference — use your judgement` is a real answer the planner can act on; a dead-end question is what makes people abandon capture entirely.
- **Typing is a peer field, not a reveal.** The options are the planner's guesses from repo evidence, so the person's own words sit under them as one input that says "or" — click an option or type, and whichever came last is the answer. An earlier version hid the field behind a _"Something else"_ row; being a door people had to find was worse than the mild risk of it reading as the default. It is deliberately below the list and never focused, so the options still come first and `1`–`9` are the fast path.
- **The keyboard is the footer.** `1`–`9` pick an option, `Enter` advances, `Escape` leaves. Same three things the buttons offer, so a person who never touches the mouse loses nothing. A keystroke in a field belongs to the field: typing "2" is not a shortcut.
- **Closing abandons the session; Discard drops it.** Esc and the close button are the way out of a dialog and always mean the same thing: this session is over, and its draft stays in its own record where nothing will offer it again. Discard says so explicitly and clears the plan. Neither creates anything, and neither touches the board.
- **Confirm is the only exit that produces a ticket**, and it runs what is on screen — the checkbox ceremony belongs to the drafts dialog, not to a wizard the person drove to the end.
- **No field the planner could have written.** Title, goal, out-of-scope, acceptance and files all arrive filled in. Editing is correction, not authoring.
- **The wait says what it is waiting for.** A dialog that sits on one fixed sentence for a minute reads as broken, and the honest fix is not a better sentence: the wizard shows the same live line as the panel — the tool that is actually running, the seconds the turn has taken — with the collapsible action trace under it, so the turn's evidence is one click away instead of a second screen.

**Consequence, accepted.** The panel's `Drafts` counter no longer shows a wizard's cards. That is the cost of keeping the two surfaces apart, and it is the right side of the trade: a card the person is looking at in a dialog does not need a badge behind it, and a badge that counts drafts from a chat they never had is the cross-talk this section exists to delete.

**Tension, named.** The README says capture should cost near zero and every field is a reason to write the task down later instead of now. The wizard is the opposite shape, and the reason it is not that failure is the guard above: the person is never asked to author the spec, only to decide the things the planner could not. What changed is where capture _ends_, not what it costs — the first box is still one sentence.

**Open.** Does Confirm stay "everything on screen" when there are three cards? A wizard that runs three cards on one click is the "check all" that PLAN.md §3 refuses for the drafts dialog.

## 24. Measure the turn, or every tuning argument is a guess

**Decision.** Every planner turn writes one row to `planner_turns` in `.zelio/`: which door asked, whether it produced a plan, how long it took, how long it waited on the repo map, when the harness first spoke, how many tools it ran and how many of them failed, and how many characters went in and came out. `zelio metrics` prints p50/p90 and the last ten; `GET /api/metrics` serves the same numbers; `--json` for anything that wants to plot them.

**Why.** The first honest question about this product — "why did that take 1.8 minutes?" — could not be answered from the running system. It was answered by cloning a repo and writing a throwaway SSE probe, which is not a thing a person maintaining this should have to do twice. Percentiles rather than means: one turn that hit a cold map after a week away should not be described as "the average turn", and the p90 is the number a person actually feels.

**What is not recorded, and why.** Tokens. The RPC does not report them, and a token count derived from character count is a number that will be wrong the first time someone quotes it. Characters are recorded instead, labelled as characters, and `prompt_chars` is the one to watch when prompt size is the question.

**Notes.**

- **The log is not the board.** It is append-only, nothing reads it to draw anything, and `zelio reset` deletes it with everything else: a measurement of a turn whose tickets are gone has outlived its subject.
- **A measurement never fails a turn.** The write is wrapped: losing a row is a diagnostic bug, losing a turn is a product bug, and they are not the same size.
- **The failed turn is the most interesting row.** It is the only one that says how long the person waited for nothing, and its `error` is the harness's own words.
- **The first thing it caught was a bug this document could not see.** `mode` — the door the person came through — was dropped by the wrapper between `planTurn` and `runOrchestrator`, so every real turn got the chat prompt while every test planner got `<new-task>`. Tests passed because they inject the planner above the wrapper. The first measured new-task turn then showed 16 tool calls against the 9 a probe had recorded before the fix: the directive the wizard was supposed to have all along instructs the planner to read the repo, and it does.
- **The honest reading of that number.** The wizard's door is now measurably the slow one — 32s p50 with 16 tools, against 4s and 0 tools for a chat turn. That is the cost that §23 and this section exist to argue about, and the next change (§4 of the outside spec: a turn and tool-call budget, plus an explore subagent) has a baseline to beat.

**Open.** Does the budget belong in the card's profile, so a person can trade plan depth for speed per repo, or is it one number for the whole product?

## 25. Two prompts, one contract

**Decision.** The new-task dialog gets its own planner prompt — `new-task-prompt.ts` — and the panel keeps `prompt.ts`. What they share moved to `contract.ts`: the rules for what a ticket must contain, and the JSON block with its field rules. `runOrchestrator` picks the system prompt by the door the person came through.

**Why.** The chat's doctrine contains rules that are actively wrong for a dialog with one turn: "conversation is the default", "do not create or change a draft until the person signals", "keep those cards current". In the wizard there is no conversation, drafting _is_ the job, and there is nothing to refine. Running one prompt with a mode flag meant every improvement to the dialog had to be argued against the chat's habits.

**The strategic half.** If this door turns out to be the product — a person types what they want, answers two questions, gets a ticket, and never opens the panel — then this file has to be able to grow on its own. Two doctrines sharing a contract can do that; one prompt with a flag cannot. The orchestrator's prompt becoming the optional one is now a possible outcome rather than a rewrite.

**What is shared, and why sharing is safe.** The contract is a _protocol_, not taste: both doors emit the same JSON into the same parser. The invariants that matter are enforced in code — `validatePlan` clamps card count and question count, `normaliseQuestions` drops an option with no cost, `checkSpec` refuses a card missing a field — so the prose can drift a little without becoming a lie. The prose is also duplicated in spirit and not in text: each door argues its own version of "ask only what changes the diff", and that is the point of separating them.

**Measured, and honestly inconclusive.** The first turn on the new prompt produced a better card than the one on the chat prompt: it found the existing `/api/health`, said it extended it rather than adding a second endpoint, and wrote acceptance as observable behaviour instead of a restatement. It was also slower — 38.3s with 19 tool calls against 32.4s with 16 — but those were **different asks**, so the comparison is not valid and the numbers are not a claim. The claim is the baseline: `zelio metrics` now exists, so the next change (a turn and tool-call budget) has something to be wrong against.

**Notes.** The user turn keeps one line — "this is the start of a task; draft the card in this turn" — next to the person's words, because recency matters more than a paragraph in the system prompt. Everything else moved.

**Open.** Does the chat survive its own success? And does the dialog want a different model from the chat, now that they are separate units — the panel may want the strong one, the dialog may want the fast one.

## 26. The planner gets a tool budget

**Decision.** A planning turn gets a ceiling: ten tool calls in the panel, thirty in the new-task dialog. The number is in the prompt — `<budget tool-calls="30">`, rendered next to the door's directive — and it is enforced by the process: at the limit the harness is sent a `steer` telling it to write the block from what it has, and a turn that keeps calling tools past that is stopped with `abort` and then given one no-tool prompt to write the card. `--planner-budget` sets both doors, `ZELIO_PLANNER_BUDGET` and `ZELIO_NEW_TASK_BUDGET` tune each; zero turns it off. Every turn records the ceiling and whether it was hit, and `zelio metrics` prints the count.

**Why.** This is the answer to §24's "why did that take 1.8 minutes", and it is not a model problem. A turn cost `rounds × the model`: the wizard's first turns measured 17 and 32 tool calls at 2.0–2.6s each, which is 44.7s and 65.3s, while the repo map it was waiting on cost 150–600ms. Nothing in the turn told the planner it was spending anything, so it read until it felt finished. The fix is the cheapest sentence in this document: say the number, and stop the process at it.

**Amendment.** The wizard's ceiling was ten, and telemetry showed most new-task turns ending `capped = steer`: one description has to pay for every read, and ten bought the first three files, not the tests or the route. Thirty is the same sentence with room for the evidence a checkable card cites. The panel keeps ten because it can read again next turn; the wizard cannot.

**Why a budget and not a toggle.** A "plan mode" switch would ask the person to price a decision before they can see it. 45s against "instant" is legible; a card whose `assumed` lines quietly absorbed everything the planner skipped is not. It would also split `planner_turns` into two distributions and make the p50 measure neither. The knob that changes the wait is depth per turn, and depth has a right answer per door — ten for a chat that can read after the answer, thirty for a wizard that cannot. That is still a number, not a mode: both doors plan the same way, and the person is never asked to choose a depth.

**Why steering, and not a shorter timeout.** The timeout is the broken promise, not the mechanism: a turn killed by `timeoutMs` throws away everything it read. `steer` is a real user turn in the live session, delivered after the tool in flight and before the next model step, so the model keeps every result and spends one call writing the card. It is also the only route that does not need a second spawn. That is what makes the budget a ceiling rather than a gamble — and the fixture in `test/fixtures/tool-hungry-harness.mjs` exists to keep both halves honest.

**What a budget changes about the card.** The contract already says every guess belongs in `assumed`, so the honest failure mode of a bounded turn is a flagged card, not a missing one. Both the prompt and the steer say that in the same words: arriving at the limit with honest flags is the door working. If the measured effect is instead thinner `likely_files`, the next change is the pre-read — a HEAD-stamped brief of the files the description names, so the ten calls buy evidence instead of orientation.

**Notes.**

- **The ceiling is on tool calls, not seconds.** Rounds are what the turn actually spends, and a tool count is the one number that does not move when the provider is slow. The 240s timeout stays as the backstop for a model that is slow inside a single call.
- **Three calls of overrun before the abort.** A steer is a request; three ignored calls is a model that did not read it, and the guarantee has to come from somewhere the process cannot ignore.
- **The wrap-up is a second prompt, not a second turn.** After `agent_settled` the process still holds the conversation, so the wrap-up costs one model call and no reads. A fresh `runOrchestrator` would pay for the same files again to learn the same thing.
- **One number for both doors.** The panel measured 0–6 calls, so ten does not touch it; if it starts getting steered, the panel wants its own number and that is a measurement, not an argument.
- **The prompt edit is load-bearing.** A limit the model cannot see is a trap: it spends the last round on a file it does not need and has no turn left to write the card. Saying the number is what makes it spend the first rounds on evidence.

**Open.** Does ten survive a cold start on a large repo, or does the first turn after a week away need its own allowance? And once the pre-read lands, how many of the ten are actually evidence rather than orientation?

## 27. The machine stays awake for a run, not for the board

**Decision.** `--keep-awake` holds a `caffeinate -i -m` assertion while at least one run is live and drops it when the last one settles. The assertion is tied to the board's pid (`-w`), so a board that is killed outright cannot leave a machine awake, and the CLI stops it on SIGINT and SIGTERM. macOS only; on another platform the flag says it is ignored instead of pretending.

**Why.** A run is a stream from a model provider, so idle sleep is what ends it: the process is suspended mid-turn and the socket is dead by the time the lid is open again. Retrying is the wrong repair — the work is not at fault — and the retry budget (§21) is two.

**Why not hold it for the process's lifetime.** A board that is open all day is not a board that is working. An assertion held from start to exit keeps a laptop awake between runs, which is the setting people forget and then find in a bag at five percent. The count comes from the run manager, so the assertion exists exactly as long as the reason for it does.

**What it does not do.** Closing the lid still sleeps the machine on Apple Silicon and no assertion changes that; this buys the walked-away-with-the-lid-open case, which is the daily one. Lid-closed work is `sudo pmset -a disablesleep 1` — machine-wide, persistent, reverted with `0`, and it drains a battery in a bag — or a board running on a host that does not sleep.

**Why the display is left alone.** No `-d`: a run needs the machine, not the screen, and holding the display is what makes people believe caffeinate is expensive.

**Open.** Opt-in or on by default on macOS? A flag nobody passes buys nothing, but a flag that is on by default is an assertion the person did not ask for.

## 28. The ticket agent gets the tools it was told to use

**Decision.** A ticket run is spawned with an explicit `--tools read,bash,edit,write,grep,find,ls`, and `CODING_AGENT_PROMPT` carries a `## How to work` block: `read` instead of `cat`, `grep`/`find` instead of a shell search, `edit` instead of `sed`, every hunk of a file in one call, independent calls in one turn, no re-read to confirm an edit, and the named checks once before the commit.

**Why.** pi has all of that, but only if the spawn asks for it. `--tools` with plain names replaces pi's `defaultTools`, so the ticket toolset was whatever the machine's pi settings happened to say — on a stock install `read`, `bash`, `edit`, `write`. No `grep`, no `find`, no `ls`: every search was a `bash` call, which is the harness teaching the model to search with the shell. Naming the seven also makes the toolset the same on every machine, which it was not before.

**Why the rules are ours rather than pi's.** `--system-prompt` is a whole-prompt replacement, not a preamble: pi builds `<tools>`, `<rules>` and `<docs>` only when no custom prompt is set, so the ticket agent has been running on its role plus a `cwd`. The rulebook that says `edit` over `sed` and one `edits[]` per file was never in the request. `--append-system-prompt` restores it, at roughly 3,000 more characters per request, pi's documentation block pointing at the pi install, and a second identity line — "expert coding assistant operating inside pi" next to "coding agent working inside Zelio". Two doctrines in one prompt is the failure §25 fixed for the planners, and the ten lines that matter are cheaper to own than to inherit.

**Measured.** One real run of the probe task ("list the .md files here", `deepseek-flash`, `thinking: low`) called `bash` before the change and `find` after it — one tool call, 3.3s — and the session dump shows `toolsAdded` as the seven and the rules inside a 3.7 KB preamble. That is a tool-mix observation on n=1, not a speed claim; a ticket-sized task run both ways is the measurement that would be one.

**Open.** Do the batching rules change a real ticket's tool count, or is the model already batching and the rules are just insurance against a bad turn? And now that the developer and the planner share a tool vocabulary, does the developer still need `bash` at all beyond git, the package manager and `gh`?

## 29. A run counts what it did, once

**Decision.** Three counters ride the run row: `turns`, `tool_calls` and `failed_calls`. They come from the event stream — `turn_start` is an `AgentEvent` now — not from the trace, because the trace is capped at twelve rows and would describe a thirty-call run as a twelve-call one. The manager pass reads the total, so its "20 tool calls" signal can fire at last. `zelio metrics` prints the run summary and `/api/metrics` carries it as `runs`. The ticket spawn also passes `--no-context-files`, so the repository's AGENTS.md is in the request once.

**Why the counters.** §24 made planner turns measurable, and every tuning argument since has had a number to beat. Ticket runs had tokens and a diff and nothing else: no way to tell whether a change saved turns or merely moved them, which is why the note for the toolset change had to say "n=1". The retro pass was in the same position and had a signal that could never fire, which is the same problem wearing a different hat.

**Why delete pi's copy of the instructions rather than ours.** A session dump showed the same heading twice in one request: the run manager injects `AGENTS.md` from the board's checkout, and pi reads the worktree's copy as `<project_context>` because the spawn never said not to. The two can disagree, since one is the board's branch and the other the ticket's. Ours wins on placement: it lands before the workflow, and the board rules close the prompt, which is the order the workflow section was written for. `--no-context-files` is one flag, and it is how the planner already runs.

**The planner needed the same two things.** It already runs with `--tools`, `--no-context-files`, a repo index, a ten-call budget and the `explore` scout, so the tools were never its problem. What it lacked was the rule and the number. `--system-prompt` deletes pi's `<rules>` for the planner too, and neither planner prompt said _independent calls belong in one turn_ — eighteen calls over eighteen rounds and eighteen over four were the same row. So the line lives in `PLANNING_METHOD`, which both doors already share, and a planner turn now records `turns` and `explored` beside its calls. `calls per round` is the number that says whether the line lands: above one is batching, exactly one is reading a file at a time. `explored` is there because the scout exists to absorb exactly that, and an unused tool is a guidance problem, not a tool problem.

**Not measured yet.** No run has been measured on both sides of this change, so the counters are the precondition rather than the result. The first numbers to read are `calls per round` on planner turns and `turns (avg)` against `tool calls (avg)` on ticket runs — a run whose turns are close to its calls is not batching, and a run with many failed calls is retrying inside itself.

**Open.** Do failed calls predict a stall well enough to be an input to the breaker, or is that a number that only looks predictive after the fact? And should the time a run spends in `pnpm install` count as the run's cost, given the run is what pays it?

## Open questions, collected

1. Does the review inbox replace the board as the landing view?
2. Is the size budget measured in lines or files?
3. How many round trips before the ticket, not the agent, is treated as the failure?
4. Who writes the brief when the agent fails to — a fallback agent call, or facts only?
5. Does a cheap-lane batch merge still count as "a human merges"? It is a human click, but it is not a human read.
6. Does the QR pair the board, or the device and then a board?
7. Is the phone allowed to send back, or only read, comment and Verify?
8. Does the relay run in Zelio's Cloudflare, or the customer's own account? E2E makes the answer less load-bearing.
9. Does a retry count toward the three-round-trips rule, or is "stalled twice" its own signal?
10. Does a failed step's output outlive the run, or is the diff enough once the card reaches Review?
11. Does the new-task wizard confirm every card on screen, or per-card when a turn produces more than one?
12. Does one budget hold for both doors once the panel's turns get longer, or does the panel want its own number?
13. If the new-task dialog is the product, does the orchestrator panel become optional, or does it become the place tickets are edited after the fact?
