# Zelio

**A kanban board for your coding agents.** See what each agent is doing, what's stuck, and what's ready for review, at a glance.

```bash
npx zelio-cli
```

Run it inside your repo. A board opens in your browser. Your code, keys and models stay on your machine.

![Zelio demo: one sentence becomes a planned ticket, a second ticket skips planning, two agents work in parallel, and a reviewed diff lands in Review](https://raw.githubusercontent.com/malshaer03/zelio/main/docs/media/demo.gif)

## Why a board

Chat works for one agent on one task. With three, it falls apart:

- **You lose track** of what finished, what stalled, and what quietly did something else.
- **You become the scheduler**, holding in your head which agent is on which task.
- **Review turns into reading** a wall of text and hoping the diff matches what you meant.

On Zelio, each piece of work is a card. An agent owns it, moves it as it works, and hands you a diff to review.

## How it works

1. **Describe it.** Type or dictate one sentence. The planner reads your repo, asks only what it can't decide, and writes the ticket: goal, scope, acceptance checks.
2. **Start it.** The agent works in its own git worktree, so parallel tickets never collide. For a small fix, **Skip planning** starts it right away.
3. **Watch it.** The agent posts typed updates (`decision`, `blocker`, `done`), not chat. If it gets stuck, the card moves to **Blocked** and says what it needs.
4. **Review it.** The card lands in **Review** with the diff and the check results. Merge it, or send it back with a comment. Nothing reaches `main` without you.

![Zelio board: To Do, In Progress, Blocked, Review and Complete columns, each card owned by an agent](https://cdn.jsdelivr.net/npm/zelio-cli@latest/media/board.png)

## Features

- **Any agent.** [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex](https://github.com/openai/codex), [OpenCode](https://opencode.ai) and [pi](https://github.com/earendil-works/pi). Pick the agent, model and effort per ticket.
- **Automatic review.** A reviewer checks every diff before it reaches you, and sends it back to the agent when it finds a problem. Mention `@reviewer` or `@developer` on a card to ask for more.
- **Proof, not promises.** Agents report the commands they ran, and Zelio checks that evidence against the worktree.
- **Tests first.** Optionally, agents write the tests first, the board checks they fail, then the agent writes the code.
- **Workflows.** Standing instructions for how you want work done, given to every run.
- **A safe ceiling.** 2 to 6 agents at once, because nobody can review ten diffs in parallel.
- **Take over any time.** Open a terminal on the board (⌘J), or resume the agent's session in your own.
- **Several repos, one board.** Add projects and file tickets on any of them.
- **Local dictation.** Talk instead of typing. The speech model runs on your machine.
- **On your phone.** Choose **Pair phone** and scan the QR code to get a push when an agent is blocked or done. This is the one feature that needs a Zelio account, because the phone reaches your machine through the hosted Zelio Cloud relay.

<img src="https://cdn.jsdelivr.net/npm/zelio-cli@latest/media/mobile.png" alt="Zelio on a phone" width="300">

## Requirements

- Node.js 22+ and git.
- One agent CLI, signed in: `claude auth login`, `codex login`, `opencode auth login`, or pi.

No account needed. The first run walks you through choosing agents and models. Change them later with `npx zelio-cli setup`, and see every option with `npx zelio-cli --help`.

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
