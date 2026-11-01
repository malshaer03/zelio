import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { OrchestratorError, parsePlan, validatePlan } from "../src/orchestrator/runtime.js";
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
};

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
    expect(plan.questions).toEqual(["Which repo?"]);
    expect(plan.cards).toEqual([]);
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

  it("refuses a card the board could not run", () => {
    const plan = parsePlan('```json\n{"reply":"","questions":[],"cards":[{"title":"Do it"}]}\n```');
    expect(() => validatePlan(plan)).toThrow(/missing goal/);
  });

  it("accepts asking and drafting in the same turn", () => {
    const plan = validatePlan({ reply: "", questions: ["Which?"], cards: [{ ...CARD }] });
    expect(plan.questions).toEqual(["Which?"]);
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
      plan: async () => ({ reply: "Which repo area?", questions: ["Which area?"], cards: [] }),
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
        plan: { questions: string[] };
      };
    };
    expect(body.conversation.messages.map((message) => message.content)).toEqual([
      "make it faster",
      "Which repo area?\n\nWhich area?",
    ]);
    expect(body.conversation.plan?.questions).toEqual(["Which area?"]);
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
});
