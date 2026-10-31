# Zelio

Supervise coding agents from a kanban board instead of a chat window.

> **Status: pre-alpha.** Nothing is published yet — no npm package, no release. This README describes what Zelio is meant to be, so the shape can be argued with before it's built.

## The problem

Chat is a bad interface for supervising work you didn't do yourself.

You ask an agent for something, it replies with a wall of text, it edits files, and then you scroll up to work out what actually happened. Ask for three things at once and the thread becomes unreadable. Come back an hour later and you have no idea which request finished, which stalled, and which silently did the wrong thing.

People already solved this problem for human work: it's called a board. Work items have a state, a description, an owner, and a history. You look at it and know where things stand in five seconds.

Zelio applies that to agents. Each ticket is a unit of work an agent owns. The board shows what's happening. The ticket shows why.

## How it works

Run it inside the repo you want to work on:

```bash
npx zelio
```

A local board opens in your browser. Everything stays on your machine — your repo, your keys, your agent harness, your model.

```
1. Capture a wish          "emails should have digests"
2. Promote to a ticket     goal, out of scope, acceptance criteria, profile
3. Assign                  pick an agent profile; an instance spawns on demand
4. Start                   ticket locks, agent runs in its own git worktree
5. Watch                   agent leaves typed comments as it goes
6. Review                  agent moves the ticket to Review itself; you see the diff
7. Decide                  approve and merge, or send it back with a note
```

If the agent gets stuck, it moves its own ticket to **Blocked**, states what's blocking it and what would unblock it, and notifies you. It does not guess and it does not sit silently.

## Design rules

- **Status can't lie.** The agent doing the work owns the ticket's status. You can comment and cancel, but you can't drag a ticket that's in flight.
- **Assign ≠ run.** Assigning picks who, starting begins work. Accidental runs are how people stop trusting a tool that touches their repo.
- **One agent per ticket.** Reassigning replaces; it never stacks.
- **A worktree per ticket.** Parallel work stays mergeable, and a failed attempt can be retried without polluting `main`.
- **The human merges.** Agents propose; you approve.
- **Typed comments, not chat.** Decision, blocker, done. Free-form threads are the thing we're replacing.
- **The board is the record.** Agent conversations are not a separate channel — they land on the ticket, so a crashed agent loses nothing.

## Agent profiles

A profile is a harness, a model, a system prompt, and a tool scope. That's the reusable asset: `developer`, `reviewer`, `tester`, `assistant`.

Instances spawn on demand rather than idling. Concurrency is capped — spawning is cheap, running in parallel is not:

- profiles that write to the repo share a small cap (they contend for files)
- profiles that don't (email, research, docs) get a separate, looser cap

## Harnesses

Zelio doesn't bundle a model. It drives whatever coding agent you already have and already pay for — [pi](https://github.com/earendil-works/pi), Claude Code, Gemini CLI, and other [ACP](https://agentclientprotocol.com) agents. You pick the harness, provider, and model; keys stay where they already are.

## Autopilot (planned)

Manual mode is the default. The planned autopilot entry point:

1. Describe the goal to the orchestrator.
2. It reads the repo, asks a few questions, and drafts a **plan**: tickets, descriptions, dependencies, and who does what.
3. You edit the plan — cut, reorder, rewrite.
4. Approve, and agents start.

The orchestrator plans. It never executes and never merges. The plan is an editable artifact so you can see *why* work was split that way.

## Requirements

- Node.js 22+
- git
- one supported harness, already configured with your own API key

## Non-goals

- Hosted execution. Your machine, your keys, your data.
- A general-purpose chat UI.
- Replacing your editor or your git host.
- Agent-to-agent conversations. Coordination happens through tickets.

## Roadmap

- [ ] Board, tickets, typed comments
- [ ] One profile, one harness (pi), sequential execution
- [ ] Worktrees, diff review, send-back
- [ ] Blocked state and notifications
- [ ] Multiple profiles, concurrency caps
- [ ] Second harness via ACP
- [ ] Orchestrator and plan artifacts

## License

Closed source for now. All rights reserved.
