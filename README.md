# Zelio

**Agents don't belong in chat windows.**

Zelio puts your coding agents on a kanban board: what each one is doing, what's stuck, and what's ready for review, at a glance.

![Zelio demo: one sentence becomes a planned ticket, a second ticket skips planning, two agents work in parallel, and a reviewed diff lands in Review](https://raw.githubusercontent.com/malshaer03/zelio/main/docs/media/demo.gif)

## The problem

Chat works for one agent on one task. Start a second and a third, and it falls apart:

- **You lose track.** An hour later, scrollback can't tell you what finished, what stalled, or what quietly did something else.
- **You become the scheduler.** Nothing says which agent is on which task. You hold it all in your head.
- **Review turns into reading.** You approve work by skimming a wall of text and hoping the diff matches what you meant.

## The fix: a board

Zelio gives each piece of work a card. An agent owns the card, moves it as it works, and hands you a diff to review. One look at the board tells you where everything stands.

![Zelio board: To Do, In Progress, Blocked, Review and Complete columns, each card owned by an agent](https://cdn.jsdelivr.net/npm/zelio-cli@latest/media/board.png)

```bash
npx zelio-cli
```

Run it inside your repo. A board opens in the browser. Your code, keys and models stay on your machine.

## How it works

1. **Describe it.** Type a sentence, or dictate it. The planner reads your repo, asks only what it can't decide, and writes the ticket: goal, scope, acceptance checks.
2. **Start it.** The agent gets its own git worktree, so parallel tickets never step on each other. Press **Auto** to skip the clicks and start as soon as the ticket is ready.
3. **Watch it.** The agent reports typed updates (`decision`, `blocker`, `done`), not chat. If it gets stuck, the card moves to **Blocked** and says what it needs from you.
4. **Review it.** The card lands in **Review** with the diff and the check results. Merge it, or send it back with a comment. Nothing reaches `main` without you.

![New task: one sentence in, the planner writes the ticket](https://cdn.jsdelivr.net/npm/zelio-cli@latest/media/new-task.png)

![A ticket in Review with the agent's report and a merge button](https://cdn.jsdelivr.net/npm/zelio-cli@latest/media/review.png)

## What you get

- **Your agent, your model.** Works with [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex](https://github.com/openai/codex) and [pi](https://github.com/earendil-works/pi). Choose the harness and model per ticket.
- **Proof, not promises.** Agents finish by reporting the commands they ran, and Zelio checks that evidence against the worktree before the card reaches Review.
- **Review on the card.** Mention `@reviewer` for a second opinion or `@developer` to send work back. Merge from the board.
- **A safe ceiling.** 2 to 6 agents at once (your choice), because nobody can review ten diffs in parallel.
- **Take over any time.** Hand a ticket to your own terminal and resume the agent's session there.
- **On your phone.** Choose Pair phone on the board and scan the QR code. Get a push when an agent is blocked or done. This is the one feature that needs a Zelio account: the phone reaches your machine through the hosted Zelio Cloud relay, so pairing asks you to sign in.
- **Several repos, one board.** Add projects and file tickets on any of them.
- **Local dictation.** Talk instead of typing. The speech model runs on your machine.

<img src="https://cdn.jsdelivr.net/npm/zelio-cli@latest/media/mobile.png" alt="Zelio on a phone" width="300">

## Get started

You need Node.js 22+, git, and one agent CLI signed in (`claude auth login`, `codex login`, or pi).

```bash
cd your-repo
npx zelio-cli
```

No account needed. The first run walks you through picking the harness and models. Change them later with `npx zelio-cli setup`. Run `npx zelio-cli --help` for every option.

> **Heads up:** agents run with your user's permissions and are not sandboxed by default. An experimental, opt-in macOS sandbox exists, with real limits. Review what you merge.

## What Zelio is not

- Not a swarm. Agents don't talk to each other. Coordination happens on tickets.
- Not a chat app, an editor, or a git host.
- Not hosted. Agents run on your machine.

---

**Beta.** Published on npm as [`zelio-cli`](https://www.npmjs.com/package/zelio-cli). Closed source, all rights reserved.

Bugs, questions or feedback: [malshaer@tenorlabs.dev](mailto:malshaer@tenorlabs.dev). More at [zelio.tenorlabs.dev](https://zelio.tenorlabs.dev).

## License

[Apache-2.0](LICENSE)
