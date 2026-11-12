import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import {
  OrchestratorError,
  hasPlanBlock,
  parsePlan,
  validatePlan,
} from "../src/orchestrator/runtime.js";
import type { PlanningQuestion } from "../src/orchestrator/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;

const CARD = {
  id: "c1",
  title: "Add title search",
  goal: "Find a ticket by part of its title.",
  out_of_scope: "Searching comments.",
  acceptance: "Typing 'token' filters the board.",
  likely_files: ["src/web/App.tsx"],
  rationale: "You said finding a ticket is slow.",
  assumed: ["acceptance: assumed matching ignores case"],
  decided: [],
};

const sampleQuestion = (n: number) => ({
  id: `q${n}`,
  text: `Question ${n}?`,
  options: [
    { id: "a", label: `Yes ${n}`, cost: "one line" },
    { id: "b", label: `No ${n}`, cost: "nothing" },
  ],
});

const sampleOption = (n: number) => ({ id: `o${n}`, label: `Option ${n}`, cost: "a line" });

const json = (body: unknown): string => `\`\`\`json\n${JSON.stringify(body)}\n\`\`\``;

const SPEECH = `Here is what I found.

\`\`\`json
{"reply":"One card.","questions":[],"cards":${JSON.stringify([CARD])}}
\`\`\``;

function post(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("reading the orchestrator's output", () => {
  it("takes the json block and ignores the prose around it", () => {
    const plan = parsePlan(SPEECH);
    expect(plan.reply).toBe("One card.");
    expect(plan.cards).toHaveLength(1);
    expect(plan.cards[0]!.assumed).toEqual(["acceptance: assumed matching ignores case"]);
  });

  it("passes through questions with no cards", () => {
    const plan = parsePlan(
      '```json\n{"reply":"Need more.","questions":["Which repo?"],"cards":[]}\n```',
    );
    // A bare string is the shape every stored conversation already has, so it
    // is read as a question with no options rather than dropped.
    expect(plan.questions).toEqual([
      { id: "q1", text: "Which repo?", options: [], derived: false },
    ]);
    expect(plan.cards).toEqual([]);
  });

  it("reads a card the model never gave a decided list for", () => {
    const plan = parsePlan(SPEECH);
    expect(plan.cards[0]!.decided).toEqual([]);
  });

  it("keeps a structured question's options, evidence and recommendation", () => {
    const plan = parsePlan(
      json({
        reply: "",
        questions: [
          {
            id: "q1",
            text: "Reuse the digests table or add one?",
            derived: true,
            evidence: "src/db/db.ts:88 already has digests",
            options: [
              {
                id: "a",
                label: "Reuse the existing digests table",
                cost: "+40 lines, db.ts, needs a backfill test",
                recommended: true,
              },
              {
                id: "b",
                label: "Add a second table",
                cost: "+120 lines, one more join",
                recommended: false,
              },
            ],
          },
        ],
        cards: [],
      }),
    );

    expect(plan.questions).toEqual([
      {
        id: "q1",
        text: "Reuse the digests table or add one?",
        derived: true,
        evidence: "src/db/db.ts:88 already has digests",
        options: [
          {
            id: "a",
            label: "Reuse the existing digests table",
            cost: "+40 lines, db.ts, needs a backfill test",
            recommended: true,
          },
          {
            id: "b",
            label: "Add a second table",
            cost: "+120 lines, one more join",
            recommended: false,
          },
        ],
      },
    ]);
  });

  it("asks at most three questions, because four is a form", () => {
    const plan = parsePlan(json({ questions: [1, 2, 3, 4].map(sampleQuestion), cards: [] }));

    expect(plan.questions.map((q) => q.text)).toEqual([
      "Question 1?",
      "Question 2?",
      "Question 3?",
    ]);
  });

  it("drops a one-option question, because that is an announcement", () => {
    const plan = parsePlan(
      json({
        questions: [
          {
            id: "q1",
            text: "Which approach?",
            options: [{ id: "a", label: "Do it the obvious way", cost: "nothing extra" }],
          },
        ],
        cards: [],
      }),
    );

    expect(plan.questions).toEqual([]);
  });

  it("drops an option with no cost, and the question when nothing survives", () => {
    const plan = parsePlan(
      json({
        questions: [
          {
            id: "q1",
            text: "Where does it live?",
            options: [
              { id: "a", label: "In the panel", cost: "" },
              { id: "b", label: "  ", cost: "+10 lines" },
            ],
          },
        ],
        cards: [],
      }),
    );

    expect(plan.questions).toEqual([]);
  });

  it("keeps only the first recommendation in a question", () => {
    const plan = parsePlan(
      json({
        questions: [
          {
            id: "q1",
            text: "Which one?",
            options: [
              { id: "a", label: "First", cost: "one line", recommended: true },
              { id: "b", label: "Second", cost: "two lines", recommended: true },
            ],
          },
        ],
        cards: [],
      }),
    );

    expect(plan.questions[0]!.options.map((option) => option.recommended ?? false)).toEqual([
      true,
      false,
    ]);
  });

  it("mints ids the model left out, so an answer can name what it picked", () => {
    const plan = parsePlan(
      json({
        questions: [
          {
            text: "Which one?",
            options: [
              { label: "First", cost: "one line" },
              { label: "Second", cost: "two lines" },
            ],
          },
        ],
        cards: [],
      }),
    );

    const [question] = plan.questions;
    expect(question!.id).toBe("q1");
    expect(question!.options.map((option) => option.id)).toEqual(["q1o1", "q1o2"]);
  });

  it("drops options past the fourth", () => {
    const plan = parsePlan(
      json({
        questions: [{ id: "q1", text: "Which?", options: [1, 2, 3, 4, 5].map(sampleOption) }],
      }),
    );

    expect(plan.questions[0]!.options.map((o) => o.id)).toEqual(["o1", "o2", "o3", "o4"]);
  });

  it("treats a non-list question field as no questions", () => {
    expect(parsePlan(json({ questions: "Which?" })).questions).toEqual([]);
  });

  it("answers a turn with no json block in prose, drafting nothing", () => {
    // What a greeting actually looks like from the model: words, no block.
    const plan = parsePlan("Hey! Tell me what you want to change and I'll draft cards.");
    expect(plan.reply).toBe("Hey! Tell me what you want to change and I'll draft cards.");
    expect(plan.questions).toEqual([]);
    expect(plan.cards).toEqual([]);
  });

  it("reads a block the model upper-cased or never closed", () => {
    const plan = parsePlan('Sure.\n```JSON\n{"reply":"ok","questions":[],"cards":[]}');
    expect(plan.reply).toBe("ok");
  });

  it("takes the last block, because the first one is the example", () => {
    const plan = parsePlan(
      'Like this:\n```json\n{"reply":"example","questions":[],"cards":[]}\n```\nAnd here it is:\n```json\n{"reply":"real","questions":[],"cards":[]}\n```',
    );
    expect(plan.reply).toBe("real");
  });

  it("still refuses a turn with nothing in it", () => {
    expect(() => parsePlan("   \n")).toThrow(OrchestratorError);
  });

  it("reads a block whose last comma was written for JavaScript", () => {
    // The shape a real turn came back in: one comma after the last option's
    // cost, before the closing brace. JSON.parse refuses the whole block, and
    // the card the person could have edited was thrown away over punctuation.
    const plan = parsePlan(`I read the dialog first.

\`\`\`json
{
  "reply": "Drafted one card.",
  "questions": [
    {
      "id": "q1",
      "text": "While the planner is still thinking, what should a close attempt do?",
      "options": [
        {
          "id": "q1o1",
          "label": "Refuse it",
          "cost": "one branch in the guard",
          "recommended": true
        },
        {
          "id": "q1o2",
          "label": "Close anyway and keep the typed text",
          "cost": "text lifted into App.tsx, plus a decision about the in-flight turn's result",
        }
      ]
    }
  ],
  "cards": [${JSON.stringify(CARD)}],
}
\`\`\``);

    expect(plan.reply).toBe("Drafted one card.");
    expect(plan.cards).toHaveLength(1);
    expect(plan.questions[0]!.options.map((option) => option.id)).toEqual(["q1o1", "q1o2"]);
  });

  it("repairs the punctuation without rewriting what a value says", () => {
    const plan = parsePlan('```json\n{"reply":"one, } and { two","questions":[],"cards":[],}\n```');
    expect(plan.reply).toBe("one, } and { two");
  });

  it("fails a turn whose block cannot be read, instead of reading it back as prose", () => {
    // The old fallback turned this into a several-thousand-character "reply"
    // and the dialog called it "not enough to go on".
    const broken = 'Here you go.\n```json\n{"reply":"half","questions":[\n```';
    expect(() => parsePlan(broken)).toThrow(OrchestratorError);
    expect(() => parsePlan(broken)).toThrow(/plan block that could not be read/);
  });

  it("reads a card that quotes a fenced command, even after prose with braces", () => {
    // The block used to close on the backticks inside the body string. The
    // whole-message fallback then started at the prose's `{` and failed too, so
    // a correct plan was reported as unreadable.
    const fence = "```";
    const block = JSON.stringify(
      {
        reply: "One card.",
        questions: [],
        cards: [{ title: "Pick", goal: `Run:\n${fence}bash\npnpm test\n${fence}` }],
      },
      null,
      2,
    );
    const plan = parsePlan(
      `The dialog passes { harness, model } today.\n\n${fence}json\n${block}\n${fence}\n`,
    );
    expect(plan.cards).toHaveLength(1);
    expect(plan.cards[0]!.goal).toContain(`${fence}bash`);
    // A closing fence glued to the brace still closes the block.
    expect(
      parsePlan(`{ prose }\n${fence}json\n{"reply":"tight","questions":[],"cards":[]}${fence}`)
        .reply,
    ).toBe("tight");
  });

  it("keeps what the model wrote on the unreadable-block error", () => {
    const broken = 'Here you go.\n```json\n{"reply":"half","questions":[\n```';
    let caught: unknown;
    try {
      parsePlan(broken);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OrchestratorError);
    expect((caught as OrchestratorError).output).toBe(broken);
  });

  it("still answers in prose when the braces are prose", () => {
    const said = "Use the `{a: 1}` form in the config — that I can draft.";
    expect(parsePlan(said).reply).toBe(said);
  });

  it("treats a repairable block as the block, so a stopped turn is not wrapped twice", () => {
    expect(hasPlanBlock('```json\n{"questions":[],"cards":[],}\n```')).toBe(true);
    expect(hasPlanBlock("No block here, just words.")).toBe(false);
  });

  it("refuses a card the board could not run", () => {
    const plan = parsePlan('```json\n{"reply":"","questions":[],"cards":[{"title":"Do it"}]}\n```');
    expect(() => validatePlan(plan)).toThrow(/missing goal/);
  });

  it("accepts asking and drafting in the same turn", () => {
    const plan = validatePlan({
      reply: "",
      questions: [{ id: "q1", text: "Which?", options: [], derived: false }],
      cards: [{ ...CARD, decided: [] }],
    });
    expect(plan.questions.map((question) => question.text)).toEqual(["Which?"]);
    expect(plan.cards).toHaveLength(1);
  });
});

describe("planning over HTTP", () => {
  it("returns the plan from the injected orchestrator", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => ({ reply: "One card.", questions: [], cards: [CARD] }),
    });

    const response = await post(app, "/api/orchestrator/messages", token, {
      text: "search by title",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      conversation: {
        messages: { role: string; content: string }[];
        plan: { cards: { title: string }[] };
      };
    };
    expect(body.conversation.plan.cards[0]!.title).toBe("Add title search");
    expect(body.conversation.messages).toEqual([
      { role: "user", content: "search by title", kind: "message" },
      { role: "assistant", content: "One card.", kind: "message" },
    ]);
  });

  it("keeps the conversation when the panel is reloaded", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      // A planner can still hand back the legacy string form; the route is the
      // second clamp, so it arrives structured.
      plan: async () => ({
        reply: "Which repo area?",
        questions: ["Which area?"] as unknown as PlanningQuestion[],
        cards: [],
      }),
    });

    await post(app, "/api/orchestrator/messages", token, { text: "make it faster" });

    // A fresh window, same database: the transcript and the draft plan are there.
    const reopened = createApp({ db, token, port: PORT });
    const response = await reopened.request(`http://${HOST}/api/orchestrator`, {
      headers: { host: HOST, "x-zelio-token": token },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      conversation: {
        messages: { role: string; content: string }[];
        plan: { questions: { text: string }[] };
      };
    };
    expect(body.conversation.messages.map((message) => message.content)).toEqual([
      "make it faster",
      "Which repo area?",
    ]);
    // Questions are structured now, so they live in the plan where the panel
    // can render their options, not pasted into the transcript as prose.
    expect(body.conversation.plan?.questions.map((question) => question.text)).toEqual([
      "Which area?",
    ]);
  });

  it("starts a new conversation without deleting the old one", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => ({ reply: "ok", questions: [], cards: [] }),
    });

    await post(app, "/api/orchestrator/messages", token, { text: "first" });
    const fresh = await post(app, "/api/orchestrator/reset", token, {});

    expect(fresh.status).toBe(200);
    const body = (await fresh.json()) as { conversation: { messages: unknown[]; plan: unknown } };
    expect(body.conversation.messages).toEqual([]);
    expect(body.conversation.plan).toBeNull();
    expect(db.stats().messages).toBe(2);
  });

  it("closes the review by recording what the person did", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => ({ reply: "One card.", questions: [], cards: [CARD] }),
    });

    await post(app, "/api/orchestrator/messages", token, { text: "search by title" });
    const response = await post(app, "/api/orchestrator/confirmed", token, {
      created: 1,
      kept: 0,
    });

    const body = (await response.json()) as {
      conversation: { plan: unknown; messages: { content: string }[] };
    };
    expect(body.conversation.plan).toBeNull();
    expect(body.conversation.messages.at(-1)?.content).toBe("Started 1 card.");
  });

  it("requires a message", async () => {
    const app = createApp({ db: new ZelioDb(":memory:"), token: generateToken(), port: PORT });
    const response = await post(app, "/api/orchestrator/messages", generateToken(), { text: "" });
    expect([400, 401]).toContain(response.status);
  });

  it("reports a harness failure as a bad gateway, not a 500", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => {
        throw new OrchestratorError("harness", "pi: not found");
      },
    });

    const response = await post(app, "/api/orchestrator/messages", token, { text: "anything" });

    expect(response.status).toBe(502);
  });

  it("creates a ticket with a full spec so a confirmed card is runnable", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT });

    const response = await post(app, "/api/tickets", token, {
      title: CARD.title,
      goal: CARD.goal,
      out_of_scope: CARD.out_of_scope,
      acceptance: CARD.acceptance,
      likely_files: CARD.likely_files,
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as { ticket: { state: string; goal: string } };
    expect(body.ticket.state).toBe("proposed");
    expect(body.ticket.goal).toBe(CARD.goal);
  });

  it("refuses a card whose verify command cannot run, and says which", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT });
    const card = {
      title: CARD.title,
      goal: CARD.goal,
      out_of_scope: CARD.out_of_scope,
      acceptance: CARD.acceptance,
      likely_files: CARD.likely_files,
    };

    const refused = await post(app, "/api/tickets", token, {
      ...card,
      verify: [{ label: "unit", command: "ppnm-zelio-missing test test/top-bar.test.ts" }],
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain(
      '"ppnm-zelio-missing" is not a command on this machine',
    );
    expect(db.listTickets()).toHaveLength(0);

    const accepted = await post(app, "/api/tickets", token, {
      ...card,
      verify: [{ label: "status", command: "git status" }],
    });
    expect(accepted.status).toBe(201);
  });

  it("keeps the planner's intent line when no conversation carries the person's words", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT });

    const response = await post(app, "/api/tickets", token, {
      title: CARD.title,
      goal: CARD.goal,
      out_of_scope: CARD.out_of_scope,
      acceptance: CARD.acceptance,
      likely_files: CARD.likely_files,
      rationale: CARD.rationale,
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as { ticket: { context?: string[] } };
    expect(body.ticket.context).toEqual([`User intent: ${CARD.rationale}`]);
  });
});
