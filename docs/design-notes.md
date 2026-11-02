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

**Decision.** Tabs follow the moment. **In progress:** comments (default), spec, and terminal output as a drawer rather than a peer tab. **Review:** the verdict strip pinned at the top — criteria, checks, size, tests — then Brief and Diff. The three-dot menu holds named settings (checklist, budget, reviewer) and an "apply to profile" action; it never holds a free-text prompt field.

**Why.** Watching agents is the behaviour this product exists to replace, so the terminal must not be one click from being the default. The spec has to be read-only during a run: the agent is executing a document, and editing it mid-flight means no diff will make sense afterwards. Snapshotting the spec per run also removes most of the reason to look at the terminal, since the person can see the exact prompt instead of inferring it from output. A per-ticket prompt field is where the product leaks: tune three cards by hand and the orchestrator's specs stop meaning anything.

**Notes.** Tab priority is state-dependent. Trouble while running surfaces through the timeline — a `blocker` or `decision` comment, or silence measured in minutes — not through output. Trouble after the fact surfaces in Brief and Diff.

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

## Open questions, collected

1. Does the review inbox replace the board as the landing view?
2. Is the size budget measured in lines or files?
3. How many round trips before the ticket, not the agent, is treated as the failure?
4. Who writes the brief when the agent fails to — a fallback agent call, or facts only?
5. Does a cheap-lane batch merge still count as "a human merges"? It is a human click, but it is not a human read.
