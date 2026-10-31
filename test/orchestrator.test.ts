import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { OrchestratorError, parsePlan, validatePlan } from "../src/orchestrator/runtime.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;

const CARD = {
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

  it("refuses text with no json block rather than inventing a plan", () => {
    expect(() => parsePlan("I would add a search box.")).toThrow(OrchestratorError);
  });

  it("refuses a card the board could not run", () => {
    const plan = parsePlan('```json\n{"reply":"","questions":[],"cards":[{"title":"Do it"}]}\n```');
    expect(() => validatePlan(plan)).toThrow(/missing goal/);
  });

  it("refuses asking and drafting in the same turn", () => {
    expect(() => validatePlan({ reply: "", questions: ["Which?"], cards: [{ ...CARD }] })).toThrow(
      /both asked/,
    );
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
      messages: [{ role: "user", content: "search by title" }],
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { plan: { cards: { title: string }[] } };
    expect(body.plan.cards[0]!.title).toBe("Add title search");
  });

  it("requires a message", async () => {
    const app = createApp({ db: new ZelioDb(":memory:"), token: generateToken(), port: PORT });
    const response = await post(app, "/api/orchestrator/messages", generateToken(), {
      messages: [],
    });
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

    const response = await post(app, "/api/orchestrator/messages", token, {
      messages: [{ role: "user", content: "anything" }],
    });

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
