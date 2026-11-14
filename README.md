# Zelio

Supervise a crew of coding agents from a kanban board instead of a chat window.

> **Status: beta.** Published on npm as [`zelio-cli`](https://www.npmjs.com/package/zelio-cli); the command it installs is `zelio`. Expect rough edges, and parts of this README (Autopilot, the roadmap) describe where Zelio is going rather than what ships today.

## The problem

Chat is a serial interface for parallel work.

One agent and one task at a time is fine in a chat window. The moment you have three things in flight it breaks, in three specific ways:

- **No state.** Scrollback is not a record. Come back an hour later and you can't tell what finished, what stalled, and what silently did something else.
- **No ownership.** Nothing says which agent is on which task. You hold that in your head, so you become the scheduler.
- **No review surface.** You approve work by reading a wall of text and hoping the diff was what you meant. Reviewing three of those in a row is how people stop reading.

So the work drifts toward writing longer and longer prompts, then reading longer and longer answers. You spend the day chatting about work instead of reviewing work.

The fix isn't a better chat. It's giving work _state_: somewhere it can sit, be owned, be blocked, and be reviewed. People solved this for human teams decades ago, and the answer was a board.

## What Zelio is

A local board where every card is a unit of work an agent owns.

You capture intents, promote the real ones into tickets, assign an agent, and watch. The agent moves its own ticket as it works and leaves typed comments. You review the diff and decide. In five seconds the board tells you where everything stands; the ticket tells you why.

**Not a swarm.** Zelio runs a small crew of agents you chose, each on one ticket, each in its own worktree. Agents don't talk to each other, nothing self-organises, and nothing merges without you. The interesting problem isn't making agents autonomous — it's making them _supervisable_.

### Chat vs. board

|                        | Chat                    | Zelio                  |
| ---------------------- | ----------------------- | ---------------------- |
| Where the record lives | scrollback              | the ticket             |
| Who owns the task      | your memory             | the agent, visibly     |
| Parallel work          | one thread, interleaved | one ticket each        |
| Reviewing output       | read the transcript     | read the diff          |
| When an agent stalls   | you notice hours later  | Blocked, with a reason |

## The flow

Run it inside the repo you want to work on:

```bash
npx zelio-cli
```

Or install it once and run `zelio` from any repo:

```bash
npm install -g zelio-cli
zelio
```

A board opens in your browser. Everything stays on your machine — your repo, your keys, your harness, your model.

On a new machine, the terminal setup takes a minute: pick the **harness**
(pi, Codex or Claude Code), then the **planner model**, then the **developer model**. It
installs the selected CLI if it is missing. Each model list starts with
**Harness default**. There is no thinking-effort question: the planner picks the
effort for each ticket. The same harness runs the planner and profiles without
an explicit harness. Run `zelio setup` any time to choose or check again.

Claude Code runs with your own sign-in, a subscription login or an API key,
and Zelio never runs it in `--bare` mode, which would ignore a subscription login.

Codex must already have a stored sign-in from `codex login` or
`codex login --with-api-key`. Zelio checks that sign-in and never accepts an
API key from an environment variable as Codex app-server authentication.

**1. Capture.** Describe the work: "emails should have digests." No form, no schema — a sentence, or a paragraph. The planner reads the repo and asks the few decisions it cannot make for you, one at a time, each option carrying what it costs. Wishes are free-form on purpose; the cost of capturing should be near zero.

**2. Promote.** The planner writes the ticket for you — goal, out of scope, acceptance criteria, likely files, and which profile should do it — and you confirm or discard it in the same dialog. Nothing is drafted from your taste alone, and no field is one you had to fill in.

**3. Assign.** Pick a profile from the right-hand panel. A `touches_repo` flag on the profile decides whether it competes for a slot with the other code agents. Assigning is not starting.

**4. Start.** The card moves to In Progress and locks — you can comment or cancel, but you can't drag a ticket that's in flight. The agent gets its own git worktree, so parallel tickets stay mergeable.

**5. Watch.** Comments arrive as the agent works, typed: `decision`, `blocker`, `done`. Not a chat thread — three kinds of event, each with a meaning the board can act on.

**6. Review.** The agent moves its own card to Review and attaches the diff. Code tickets get a diff; task tickets (email, research, docs) get an artifact instead. You're reading a change, not a transcript.

**7. Decide.** Approve and merge, or send it back with a note. Sending back re-prompts in the same worktree; nothing restarts from scratch and nothing lands on `main` without you.

**When an agent gets stuck** it moves its own card to Blocked, states what's blocking it and what would unblock it, and notifies you. It doesn't guess and it doesn't sit silently. No auto-resume in the first version — you decide.

### Autopilot (planned)

Manual mode is the default. Later, the same loop with a planner in front:

1. Describe the goal in the side panel.
2. The orchestrator reads the repo, asks a few questions, and drafts a **plan**: tickets, descriptions, dependencies, and who does what.
3. You edit the plan — cut, reorder, rewrite.
4. Approve, and agents start.

The orchestrator plans. It never executes and never merges. The plan stays an editable artifact so you can see _why_ the work was split that way.

## Design rules

- **Status can't lie.** The agent doing the work owns the ticket's status. A board that drifts from reality is worse than no board.
- **Assign ≠ run.** Assigning picks who, starting begins work. Accidental runs are how people stop trusting a tool that touches their repo.
- **One agent per ticket.** Reassigning replaces; it never stacks.
- **A worktree per ticket.** Parallel work stays mergeable, and a failed attempt retries without polluting `main`.
- **The human merges.** Agents propose; you approve.
- **Typed comments, not chat.** Decision, blocker, done. Free-form threads are the thing we're replacing.
- **The board is the record.** Agent output lands on the ticket, so a crashed agent loses nothing.

## Agent profiles

A profile is a harness, a model, a system prompt, a tool scope, and a thinking level. That's the reusable asset: `developer`, `reviewer`, `tester`, `assistant`.

Developer tasks use the selected harness's installed skills automatically: Codex, Claude Code, or Pi discovers its own user and project skills, advertises their names and descriptions, and loads instructions only when relevant. No import into Zelio is needed; the harness's skill configuration still applies. For Claude Code that means your user and project settings are read to find skills, with hooks switched off. Skills saved in Zelio and selected on a card are also included as full instructions for that task. Native skill loading stays off for planning and other profiles.

Thinking is part of the profile: `developer` and `tester` run at `low`, `reviewer` at `high`, and `assistant` at `low`. The planner defaults to `high` because the spec is the product. Change that default in Settings, or override it for one capture with the effort slider in the new-task dialog. `--planner-thinking` and `ZELIO_PLANNER_THINKING` still work for a process. On a model with no real `medium` level — DeepSeek Flash maps it to nothing — pi clamps upward to `high`, so `low` is the step below high that actually exists.

A planning turn also gets a scope, not just a level: the panel gets ten tool calls, the new-task dialog thirty, because a chat can read across turns and the wizard cannot. The number is said in the prompt and enforced by stopping the turn, at which point the planner writes the card from what it read and flags the rest in `assumed`. Override both with `--planner-budget`, or tune each door with `ZELIO_PLANNER_BUDGET` and `ZELIO_NEW_TASK_BUDGET`; zero turns it off.

Instances spawn on demand rather than idling. Concurrency is capped, because spawning is cheap and running in parallel is not:

- one board-wide cap, editable in Settings from 2 to 6; it defaults to 2
- the allocator reads it on every pass, so raising it lets the queued cards start without a restart
- reviewers and comment runs count against the same cap, because they share the machine and the provider

The cap is a product decision, not a technical one: nobody can review ten diffs at once.

## Comments

A ticket's Activity tab has one comment field; typing `@` autocompletes the profiles. Mentioning `@reviewer` on a review ticket starts a read-only review in the worktree, keeps the card in Review, and posts the findings as a `review` comment addressed to `@user`. Mentioning `@developer` is a send-back: the card moves to In Progress, the agent works from the comment, replies, and reports back to Review when it is done.

A comment with no mention is just recorded. On a ticket that has not started yet it is saved for the next run, so an instruction written early is not lost.

Agents finish through a run-scoped result reporter, not a sequence of manual API calls. Zelio validates observed command evidence against the current worktree, records the report, and moves the ticket to Review or Blocked. Review reports retain the evidence, its limitations, and owners of any explicitly agreed later assurance gates. Passing tests is not a security guarantee, and Review never authorizes deployment. A required proof cannot be deferred as a later audit. A run that exhausts recovery without reporting is an execution that needs attention, not an inferred human blocker; its session and worktree remain available.

## Dictation

The new-task box takes a microphone, and the words follow you as you speak —
no service, no key, and the audio never leaves the machine. It is opt-in,
because a speech model is larger than the rest of Zelio.

The fast path is [Moonshine](https://github.com/usefulsensors/moonshine): a
~30M-parameter model built for short utterances, so a phrase comes back in tens
of milliseconds instead of a second. It is fetched on first use (~100 MB) and
needs nothing else — no Homebrew, no key. Its trade is punctuation and repo
jargon, so [whisper.cpp](https://github.com/ggml-org/whisper.cpp) remains the
fallback, and the better choice if you want the cleanest text:

```bash
brew install whisper-cpp   # optional; Zelio fetches that model too (~150 MB)
```

`ZELIO_VOICE_ENGINE=whisper` forces whisper, `ZELIO_MOONSHINE_MODEL=base` uses
Moonshine's larger model.

Press **Dictate** below the description and talk: the words follow you as you
speak, and settle when you pause. Press it again to stop. Words land in the
field and never start the turn, so a misheard sentence is something you edit
rather than something that runs. `docs/voice-notes.md` has the tradeoffs and
the environment overrides.

## Harnesses

Zelio doesn't bundle a model. It currently supports [pi](https://github.com/earendil-works/pi), [OpenAI Codex](https://github.com/openai/codex) and [Claude Code](https://docs.claude.com/en/docs/claude-code). You choose the harness and model; credentials stay with the harness. The adapter seam is ready for future harnesses, including ACP, but those are not supported yet.

## Requirements

- Node.js 22+
- git
- pi, Codex or Claude Code CLI; Codex and Claude Code require a stored sign-in (`codex login`, `claude auth login`)

## Non-goals

- Hosted execution. Your machine, your keys, your data.
- A general-purpose chat UI.
- Autonomous swarms, or agents talking to each other. Coordination happens through tickets.
- Replacing your editor or your git host.

## Roadmap

- [ ] Board, tickets, typed comments
- [ ] One profile, one harness (pi), sequential execution
- [ ] Worktrees, diff review, send-back
- [ ] Blocked state and notifications
- [ ] Multiple profiles, concurrency caps
- [x] Second harness (Codex)
- [ ] Orchestrator and plan artifacts

## License

Closed source for now. All rights reserved.
