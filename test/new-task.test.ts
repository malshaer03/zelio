import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentEvent, AgentRuntime } from "../src/run/types.js";
import { MAX_MESSAGE_CHARS } from "../src/limits.js";
import { buildPrompt } from "../src/orchestrator/runtime.js";
import type { DraftCard, Plan, PlanMode } from "../src/orchestrator/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import {
  COMMENT_CHARS,
  keepEdits,
  nextStage,
  reworkMessage,
} from "../src/web/components/new-task.js";
import { buildTicketPrompt } from "../src/run/prompt.js";
import { reviewPacket } from "../src/run/auto-review.js";

const PORT = 7430;
const HOST = `127.0.0.1:${PORT}`;
const made: string[] = [];

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "zelio-plan-to-run-"));
  made.push(root);
  execFileSync("git", ["-C", root, "init", "-q", "-b", "main"]);
  writeFileSync(join(root, "README.md"), "planner handoff test\\n");
  execFileSync("git", ["-C", root, "add", "."]);
  execFileSync("git", [
    "-C",
    root,
    "-c",
    "user.name=zelio",
    "-c",
    "user.email=zelio@example.invalid",
    "commit",
    "-qm",
    "init",
  ]);
  return root;
}

afterEach(async () => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const card = (over: Partial<DraftCard> = {}): DraftCard => ({
  id: "c1",
  title: "Weekly digests",
  goal: "Digests arrive once a week.",
  out_of_scope: "Daily digests.",
  acceptance: "A digest exists for the week that was.",
  likely_files: ["src/digest.ts"],
  rationale: "You said digests should be weekly.",
  assumed: ["goal: assumed one digest per week, not per user"],
  decided: [],
  ...over,
});

const empty: Plan = { reply: "Tell me more.", questions: [], cards: [] };

async function post(
  app: ReturnType<typeof createApp>,
  path: string,
  token: string,
  body: unknown,
): Promise<Response> {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

interface Turn {
  id: string;
  messages: { role: string; content: string }[];
  plan: Plan | null;
}

/**
 * The wizard's first step. The session id is the whole point: it is a different
 * conversation from the panel's, and every later turn has to name it.
 */
async function startSession(
  app: ReturnType<typeof createApp>,
  token: string,
  text = "weekly digests",
): Promise<string> {
  const response = await post(app, "/api/orchestrator/intent", token, { text });
  const body = (await response.json()) as { conversation: Turn };
  return body.conversation.id;
}

describe("one line into the planner", () => {
  it("keeps a person's edited handoff when a replan leaves that field unchanged", () => {
    const before = [card({ plan: "## Invariants\nKeep opt-in behavior." })];
    const edited = [card({ plan: "## Invariants\nKeep opt-in and retry behavior." })];
    const unchanged = [card({ plan: "## Invariants\nKeep opt-in behavior." })];
    const changed = [card({ plan: "## Invariants\nKeep existing opt-in and idempotency." })];
    expect(keepEdits(before, edited, unchanged)[0]?.plan).toContain("retry behavior");
    expect(keepEdits(before, edited, changed)[0]?.plan).toContain("idempotency");
  });

  it("reaches a draft card without any other field", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const modes: (PlanMode | undefined)[] = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async (_messages, _brief, _draft, _board, _onStatus, _handoff, mode) => {
        modes.push(mode);
        return { reply: "Drafted it.", questions: [], cards: [card()] };
      },
    });

    const response = await post(app, "/api/orchestrator/intent", token, {
      text: "digests should be weekly",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { conversation: Turn };
    expect(body.conversation.plan?.cards).toHaveLength(1);
    // One pass: a board with no linked repo has no intake, and the draft writes
    // the card from the search's findings.
    expect(modes).toEqual(["new-task"]);
    expect(body.conversation.messages[0]).toEqual({
      role: "user",
      content: "(new task) digests should be weekly",
      kind: "message",
    });
    // Capture is not filing: nothing runs and nothing becomes a ticket.
    expect(db.listTickets()).toEqual([]);
  });

  it("carries the task conversation and decisions through a stored ticket into the developer run", async () => {
    const root = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const prompts: string[] = [];
    const runtime: AgentRuntime = {
      spawn(_cwd, prompt) {
        prompts.push(prompt);
        return {
          aborted: false,
          abort() {},
          events: (async function* (): AsyncGenerator<AgentEvent> {
            yield { type: "exit", code: 1, stderr: "fixture stopped", timedOut: false };
          })(),
        };
      },
    };
    let turn = 0;
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: root,
      runtime,
      retryPolicy: { maxAttempts: 1 },
      plan: async () => {
        turn += 1;
        return turn === 1
          ? {
              reply: "Which send time?",
              questions: [
                {
                  id: "q1",
                  text: "When should it send?",
                  derived: false,
                  options: [
                    {
                      id: "q1o1",
                      label: "Monday morning",
                      cost: "Uses the weekly schedule",
                      recommended: true,
                    },
                    {
                      id: "q1o2",
                      label: "Friday evening",
                      cost: "Uses a different schedule",
                      recommended: false,
                    },
                  ],
                },
              ],
              cards: [],
            }
          : {
              reply: "Drafted.",
              questions: [],
              cards: [
                card({
                  title: "Send weekly digests",
                  goal: "Send opted-in users one digest every Monday morning.",
                  out_of_scope: "Daily digests and changes to opt-in settings.",
                  acceptance:
                    "An opted-in user receives one digest on Monday morning; a user who did not opt in receives none; an empty week sends no digest.",
                  context: ["reuse src/digest.ts:12 — existing weekly digest formatter"],
                  plan: "## Code paths\n- `src/digest.ts` formats each digest.\n## Invariants\n- Respect opt-in state.\n## User journey\n- A person receives Monday mail.\n## Risks and unknowns\n- Unknown whether empty weeks are filtered.\n## Verification\n- Exercise opted-in and opted-out sends.",
                  rationale: "You want weekly delivery without changing opt-in behavior.",
                  assumed: ["failure: assumed an empty week should send no digest"],
                }),
              ],
            };
      },
    });

    try {
      const session = await startSession(
        app,
        token,
        "Send weekly digests Monday morning, only to opted-in users; do not change daily behavior.",
      );
      const answer = await post(app, "/api/orchestrator/messages", token, {
        conversationId: session,
        text: "Monday morning",
        answers: [{ questionId: "q1", optionId: "q1o1" }],
      });
      expect(answer.status).toBe(200);
      const turnBody = (await answer.json()) as { conversation: Turn };
      const planned = turnBody.conversation.plan?.cards[0];
      expect(planned?.decided).toContain("person chose Monday morning");

      const created = await post(app, "/api/tickets", token, {
        ...planned,
        conversationId: session,
      });
      expect(created.status).toBe(201);
      const saved = (await created.json()) as {
        ticket: { id: string; context?: string[]; plan?: string | null };
      };
      const persisted = db.getTicket(saved.ticket.id)!;
      expect(persisted.plan).toContain("Respect opt-in state");
      expect(buildTicketPrompt(persisted)).toContain(persisted.plan!);
      expect(
        reviewPacket({
          ticketId: persisted.id,
          title: persisted.title,
          goal: persisted.goal,
          outOfScope: persisted.out_of_scope,
          acceptance: persisted.acceptance,
          context: persisted.context ?? [],
          plan: persisted.plan,
          screenshots: [],
          diff: "(diff)",
          round: 1,
          earlier: [],
          worktreePath: root,
        }),
      ).toContain("Unknown whether empty weeks are filtered.");
      expect(saved.ticket.context).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            "Original user intent: (new task) Send weekly digests Monday morning",
          ),
          "Planner decision: person chose Monday morning",
          "Planner assumption: failure: assumed an empty week should send no digest",
        ]),
      );
      // The person's words are on the card once: their answers are decisions,
      // not a second copy inside the intent line, and the planner's paraphrase
      // is left off when the original is there.
      const context = saved.ticket.context ?? [];
      expect(context.join("\n")).not.toContain("Answers to your questions");
      expect(context.some((line) => line.startsWith("User intent:"))).toBe(false);

      const confirmed = await post(app, `/api/tickets/${saved.ticket.id}/confirm`, token, {});
      expect(confirmed.status).toBe(200);
      await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 15_000, interval: 10 });
      await vi.waitFor(
        () => {
          const run = db.latestAgentRun(saved.ticket.id);
          if (!run || run.state === "running") throw new Error("developer run is still running");
        },
        { timeout: 15_000, interval: 10 },
      );
      for (const value of saved.ticket.context ?? []) expect(prompts[0]).toContain(value);
      expect(prompts[0]).toContain("Monday morning");
      expect(prompts[0]).toContain("only to opted-in users");
      expect(prompts[0]).toContain("empty week sends no digest");
    } finally {
      db.close();
    }
  });

  it("keeps the new-task mode on an answer turn", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const modes: (PlanMode | undefined)[] = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async (_messages, _brief, _draft, _board, _onStatus, _handoff, mode) => {
        modes.push(mode);
        return { reply: "Drafted it.", questions: [], cards: [card()] };
      },
    });

    const first = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    const saved = (await first.json()) as { conversation: Turn };
    const answer = await post(app, "/api/orchestrator/messages", token, {
      text: "reuse it",
      conversationId: saved.conversation.id,
    });

    expect(answer.status).toBe(200);
    // The intent drafts in its own request; the answer turn drafts again.
    expect(modes).toEqual(["new-task", "new-task"]);
  });

  it("hands the planner the model the dialog chose, on every pass", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const models: (string | undefined)[] = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async (...args) => {
        models.push(args[14]);
        return { reply: "Drafted it.", questions: [], cards: [card()] };
      },
    });

    const first = await post(app, "/api/orchestrator/intent", token, {
      text: "digests",
      model: " gpt-6-astra ",
    });
    expect(first.status).toBe(200);
    const saved = (await first.json()) as { conversation: Turn };
    // An answer turn carries its own choice; a blank one means "the saved model".
    await post(app, "/api/orchestrator/messages", token, {
      text: "reuse it",
      conversationId: saved.conversation.id,
      model: "gpt-6-luna",
    });
    await post(app, "/api/orchestrator/messages", token, {
      text: "and the header",
      conversationId: saved.conversation.id,
      model: "  ",
    });

    expect(models).toEqual(["gpt-6-astra", "gpt-6-luna", undefined]);
  });

  it("runs every pass on the harness the dialog picked, and refuses an unknown one before planning", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const runs: unknown[][] = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async (...args) => {
        runs.push([args[14], args[15]]);
        return { reply: "Drafted it.", questions: [], cards: [card()] };
      },
    });

    const first = await post(app, "/api/orchestrator/intent", token, {
      text: "digests",
      harness: "codex",
      model: "gpt-6-astra",
    });
    expect(first.status).toBe(200);
    const saved = (await first.json()) as { conversation: Turn };
    await post(app, "/api/orchestrator/messages", token, {
      text: "reuse it",
      conversationId: saved.conversation.id,
      harness: "codex",
      model: "gpt-6-astra",
    });
    // A harness the server does not know is an error the dialog shows, not a turn.
    const unknownAnswer = await post(app, "/api/orchestrator/messages", token, {
      text: "and this",
      conversationId: saved.conversation.id,
      harness: "nope",
    });
    expect(unknownAnswer.status).toBe(400);
    expect(await unknownAnswer.json()).toEqual({ error: "unknown harness: nope" });
    const unknownIntent = await post(app, "/api/orchestrator/intent", token, {
      text: "digests",
      harness: "nope",
    });
    expect(unknownIntent.status).toBe(400);
    expect(await unknownIntent.json()).toEqual({ error: "unknown harness: nope" });

    // The intent is one planner pass, and so is the answer. The two refused calls ran none.
    expect(runs).toEqual([
      ["gpt-6-astra", "codex"],
      ["gpt-6-astra", "codex"],
    ]);
  });

  it("refuses a description with nothing in it", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT });
    const response = await post(app, "/api/orchestrator/intent", token, { text: "   " });

    expect(response.status).toBe(400);
    expect(db.stats().messages).toBe(0);
  });

  it("takes a paragraph, and keeps its line breaks", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const seen: string[] = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async (messages) => {
        seen.push(messages.at(-1)?.content ?? "");
        return { reply: "Drafted it.", questions: [], cards: [card()] };
      },
    });

    const said = [
      "Digests should be weekly, not daily.",
      "They should go out Monday morning, and only to people who opted in.",
    ].join("\n");
    const response = await post(app, "/api/orchestrator/intent", token, { text: said });

    expect(response.status).toBe(200);
    // A description is not a title: the planner reads what the person wrote,
    // including the shape they wrote it in.
    expect(seen[0]).toBe(`(new task) ${said}`);
  });

  it("refuses a description that is a message-length essay", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, plan: async () => empty });
    const response = await post(app, "/api/orchestrator/intent", token, {
      text: "x".repeat(MAX_MESSAGE_CHARS + 1),
    });

    expect(response.status).toBe(400);
    expect(db.stats().messages).toBe(0);
  });

  it("refuses a second intent while the first is still planning", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    // A planner that parks, so the second Enter lands in the window where one
    // turn is already in flight.
    const gate: { open: () => void } = { open: () => undefined };
    const parked = new Promise<void>((resolve) => {
      gate.open = resolve;
    });
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => {
        await parked;
        return empty;
      },
    });

    const first = post(app, "/api/orchestrator/intent", token, { text: "weekly digests" });
    // The first turn is parked inside the planner, which is exactly the window
    // a second Enter would race into.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await post(app, "/api/orchestrator/intent", token, {
      text: "also weekly digests",
    });

    expect(second.status).toBe(409);
    gate.open();
    expect((await first).status).toBe(200);
    // One turn ran, so one title is in the transcript.
    expect(db.stats().messages).toBe(2);
  });
});

describe("the new-task directive", () => {
  it("tells the planner that a description is all the context there is", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "(new task) digests should be weekly" }],
      "",
      null,
      [],
      null,
      "new-task",
    );

    expect(prompt).toContain("<new-task>");
    // The card comes back in the dialog the person is already in, so the
    // planner is not asked to point at a surface that is behind it.
    expect(prompt).toContain("confirm or discard");
  });

  it("stays out of ordinary conversation", () => {
    const prompt = buildPrompt([{ role: "user", content: "hello" }]);
    expect(prompt).not.toContain("<new-task>");
  });
});

describe("answering a question", () => {
  const asked: Plan = {
    reply: "Which table?",
    cards: [],
    questions: [
      {
        id: "q1",
        text: "Reuse the digests table or add one?",
        derived: true,
        evidence: "src/db/db.ts:88 already has digests",
        options: [
          {
            id: "q1o1",
            label: "Reuse the existing table",
            cost: "+40 lines, db.ts",
            recommended: true,
          },
          { id: "q1o2", label: "Add a second table", cost: "+120 lines", recommended: false },
        ],
      },
    ],
  };

  it("records the choice on the cards and shows it to the planner", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const seen: string[] = [];
    let turn = 0;
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async (messages) => {
        seen.push(messages.at(-1)?.content ?? "");
        turn += 1;
        return turn === 1 ? asked : { reply: "Drafted.", questions: [], cards: [card()] };
      },
    });

    const session = await startSession(app, token);
    const response = await post(app, "/api/orchestrator/messages", token, {
      text: "reuse it",
      answers: [{ questionId: "q1", optionId: "q1o1" }],
      conversationId: session,
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { conversation: Turn };
    // The model is told what was chosen, rather than trusted to remember it.
    expect(seen[1]).toContain("Reuse the existing table");
    expect(body.conversation.plan?.cards[0]!.decided).toEqual([
      "person chose Reuse the existing table",
    ]);
  });

  const runOnce = async (answers?: { questionId: string; optionId?: string }[]) => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    let turn = 0;
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => {
        turn += 1;
        return turn === 1 ? asked : { reply: "Drafted.", questions: [], cards: [card()] };
      },
    });
    const session = await startSession(app, token);
    const response = await post(app, "/api/orchestrator/messages", token, {
      text: answers ? "reuse it" : "no preference",
      ...(answers ? { answers } : {}),
      conversationId: session,
    });
    return ((await response.json()) as { conversation: Turn }).conversation.plan;
  };

  it("records the same card count and ids whether or not a question was answered", async () => {
    const answered = await runOnce([{ questionId: "q1", optionId: "q1o1" }]);
    const skipped = await runOnce();

    expect(answered?.cards.map((item) => item.id)).toEqual(skipped?.cards.map((item) => item.id));
    expect(answered?.cards).toHaveLength(skipped?.cards.length ?? -1);
    expect(skipped?.cards[0]!.decided).toEqual([]);
  });

  it("ignores an answer to a question that is no longer on the table", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    let turn = 0;
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => {
        turn += 1;
        return turn === 1 ? asked : { reply: "Drafted.", questions: [], cards: [card()] };
      },
    });

    const session = await startSession(app, token);
    const response = await post(app, "/api/orchestrator/messages", token, {
      text: "that one",
      answers: [{ questionId: "nope", optionId: "gone" }],
      conversationId: session,
    });

    const body = (await response.json()) as { conversation: Turn };
    expect(response.status).toBe(200);
    expect(body.conversation.plan?.cards[0]!.decided).toEqual([]);
  });
});

describe("the wizard's next step", () => {
  const asked: Plan = {
    reply: "Which table?",
    cards: [card()],
    questions: [
      {
        id: "q1",
        text: "Reuse the digests table or add one?",
        derived: false,
        options: [{ id: "q1o1", label: "Reuse it", cost: "+40 lines", recommended: true }],
      },
    ],
  };

  it("asks before it shows the card, because an answer can change it", () => {
    expect(nextStage(asked, 0)).toBe("questions");
  });

  it("stops asking after two rounds and shows the card", () => {
    // A third round is a ticket problem, not a question problem.
    expect(nextStage(asked, 1)).toBe("questions");
    expect(nextStage(asked, 2)).toBe("review");
  });

  it("goes straight to the card when there is nothing to ask", () => {
    expect(nextStage({ ...asked, questions: [] }, 0)).toBe("review");
  });

  it("says so plainly when a turn produced neither", () => {
    expect(nextStage({ reply: "Tell me more.", questions: [], cards: [] }, 0)).toBe("empty");
    expect(nextStage(null, 0)).toBe("empty");
  });
});

/** A planner that answers the same way every time, or walks a script. */
const planning = (turns: Plan[]) => {
  let turn = 0;
  return async () => turns[Math.min(turn++, turns.length - 1)]!;
};

describe("the wizard's own conversation", () => {
  it("does not write into the chat the panel shows", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const panel = db.activeConversation();
    db.appendMessage("user", "what should I build next?", "message", panel.id);
    db.appendMessage("assistant", "Depends on the week.", "message", panel.id);
    const before = db.activeConversation().messages.length;

    const app = createApp({
      db,
      token,
      port: PORT,
      plan: planning([{ reply: "Which table?", cards: [], questions: [] }, empty]),
    });

    const session = await startSession(app, token, "emails should have digests");
    await post(app, "/api/orchestrator/messages", token, {
      text: "reuse it",
      conversationId: session,
    });

    // The person drafting a ticket is not chatting with the orchestrator, so the
    // panel's transcript is exactly as long as it was.
    const after = db.activeConversation();
    expect(after.id).toBe(panel.id);
    expect(after.messages).toHaveLength(before);
    // The turns are not lost; they are in the session that owns them.
    expect(db.getConversation(session)?.messages).toHaveLength(4);
    expect(db.getConversation(session)?.kind).toBe("task");
  });

  it("lets a panel turn and a wizard session coexist without either becoming the other", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: planning([{ reply: "Drafted.", questions: [], cards: [card()] }, empty]),
    });

    const session = await startSession(app, token, "emails should have digests");
    await post(app, "/api/orchestrator/messages", token, { text: "what about tests?" });

    // The panel's turn went to the panel's conversation, not to the session that
    // was touched most recently — that is the whole reason `kind` exists.
    expect(db.activeConversation().messages.map((m) => m.content)).toContain("what about tests?");
    expect(db.getConversation(session)?.messages.map((m) => m.content)).not.toContain(
      "what about tests?",
    );
  });

  it("keeps every write in the session it was addressed to", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: planning([{ reply: "Drafted.", questions: [], cards: [card()] }]),
    });

    const session = await startSession(app, token, "emails should have digests");
    const panel = db.activeConversation();

    // The draft, its edits and the confirm all name the session.
    await post(app, "/api/orchestrator/messages", token, {
      text: "one card please",
      conversationId: session,
    });
    const edited = await app.request(`http://${HOST}/api/orchestrator/plan`, {
      method: "PUT",
      headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: session,
        cards: [card({ title: "Weekly digests, edited" })],
      }),
    });
    expect(edited.status).toBe(200);

    const confirmed = await post(app, "/api/orchestrator/confirmed", token, {
      created: 1,
      kept: 0,
      conversationId: session,
    });
    expect(confirmed.status).toBe(200);

    expect(db.getConversation(session)?.plan).toBeNull();
    expect(db.getConversation(session)?.messages.at(-1)?.content).toBe("Started 1 card.");
    // Nothing leaked into the panel's chat, which still has no plan at all.
    expect(db.getConversation(panel.id)?.plan).toBeNull();
    expect(db.getConversation(panel.id)?.messages).toHaveLength(0);
  });

  it("refuses a turn addressed to a conversation that is not there", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, plan: planning([empty]) });

    const response = await post(app, "/api/orchestrator/messages", token, {
      text: "hello",
      conversationId: "c-does-not-exist",
    });

    expect(response.status).toBe(404);
    expect(db.stats().messages).toBe(0);
  });

  describe("a comment on the draft", () => {
    const REVISE = "split the UI from the API";

    /** The planner revises when it reads the comment, and drafts the first card otherwise. */
    const reviser =
      (seen: { draft: Plan | null; last: string }[], fail = false) =>
      async (
        messages: { content: string }[],
        _brief: unknown,
        draft: Plan | null,
      ): Promise<Plan> => {
        const last = messages.at(-1)?.content ?? "";
        seen.push({ draft, last });
        if (fail && last.includes(REVISE)) throw new Error("the harness fell over");
        return last.includes(REVISE)
          ? {
              reply: "Split it: one card for the API, one for the UI.",
              questions: [],
              cards: [
                // A revision keeps the card it was shown, and changes only its title.
                { ...(draft?.cards[0] ?? card()), title: "Serve the API alone" },
                card({ id: "c2", title: "Render the UI against the API", likely_files: [] }),
              ],
            }
          : { reply: "First draft.", questions: [], cards: [card()] };
      };

    it("is one planner turn that carries the comment and the draft, and replaces the draft", async () => {
      const db = new ZelioDb(":memory:");
      const token = generateToken();
      const seen: { draft: Plan | null; last: string }[] = [];
      const app = createApp({ db, token, port: PORT, plan: reviser(seen) });

      const session = await startSession(app, token);
      const before = seen.length;
      const response = await post(app, "/api/orchestrator/messages", token, {
        text: reworkMessage(REVISE),
        conversationId: session,
      });

      expect(response.status).toBe(200);
      // One planner pass for the comment, not one per card or per round.
      expect(seen.length - before).toBe(1);
      const turn = seen.at(-1)!;
      expect(turn.last).toContain(REVISE);
      // The planner was shown the draft it is revising, with its ids.
      expect(turn.draft?.cards.map((item) => item.id)).toEqual(["c1"]);

      const body = (await response.json()) as { conversation: Turn };
      expect(body.conversation.plan?.reply).toBe("Split it: one card for the API, one for the UI.");
      expect(body.conversation.plan?.cards.map((item) => item.title)).toEqual([
        "Serve the API alone",
        "Render the UI against the API",
      ]);
      expect(db.getConversation(session)?.plan?.cards).toHaveLength(2);
    });

    it("keeps a card field the person edited that the comment did not touch", async () => {
      const db = new ZelioDb(":memory:");
      const token = generateToken();
      const seen: { draft: Plan | null; last: string }[] = [];
      const app = createApp({ db, token, port: PORT, plan: reviser(seen) });

      const session = await startSession(app, token);
      // The dialog saves its edits before the comment turn; the planner reads them.
      const edited = "300px wide, checked in DevTools.";
      const saved = await app.request(`http://${HOST}/api/orchestrator/plan`, {
        method: "PUT",
        headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
        body: JSON.stringify({
          conversationId: session,
          cards: [card({ acceptance: edited })],
        }),
      });
      expect(saved.status).toBe(200);

      const response = await post(app, "/api/orchestrator/messages", token, {
        text: reworkMessage(REVISE),
        conversationId: session,
      });

      expect(response.status).toBe(200);
      expect(seen.at(-1)?.draft?.cards[0]?.acceptance).toBe(edited);
      // The stored card the rework replaced the draft with still carries the edit.
      expect(db.getConversation(session)?.plan?.cards[0]?.acceptance).toBe(edited);
    });

    it("leaves the previous draft in place when the planner turn fails", async () => {
      const db = new ZelioDb(":memory:");
      const token = generateToken();
      const seen: { draft: Plan | null; last: string }[] = [];
      const app = createApp({ db, token, port: PORT, plan: reviser(seen, true) });

      const session = await startSession(app, token);
      const response = await post(app, "/api/orchestrator/messages", token, {
        text: reworkMessage(REVISE),
        conversationId: session,
      });

      expect(response.status).toBe(500);
      const stored = db.getConversation(session)?.plan;
      expect(stored?.reply).toBe("First draft.");
      expect(stored?.cards.map((item) => item.id)).toEqual(["c1"]);
    });

    it("says what was asked in one message, and leaves room for a long comment", () => {
      const framed = reworkMessage(REVISE);
      expect(framed).toContain("Revise the draft");
      expect(framed).toContain(`Comment: ${REVISE}`);
      expect(reworkMessage("x".repeat(COMMENT_CHARS)).length).toBeLessThanOrEqual(
        MAX_MESSAGE_CHARS,
      );
    });
  });

  it("leaves no session behind when the first turn never lands", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => {
        throw new Error("the harness fell over");
      },
    });

    const response = await post(app, "/api/orchestrator/intent", token, { text: "digests" });

    // The client never received this session's id, so a row for it could never
    // be addressed, shown, or closed. Nothing at all is left — not even the
    // panel's own conversation, which nothing has read yet.
    expect(response.status).toBe(500);
    expect(db.stats()).toEqual({ tickets: 0, comments: 0, messages: 0, conversations: 0 });
  });
});
