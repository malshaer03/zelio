import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7490;
const HOST = `127.0.0.1:${PORT}`;

function setup() {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: PORT, mergePollMs: 0 });
  return { db, token, app };
}

function request(
  app: ReturnType<typeof createApp>,
  path: string,
  token: string,
  method = "GET",
  body?: unknown,
) {
  return app.request(`http://${HOST}${path}`, {
    method,
    headers: {
      host: HOST,
      "x-zelio-token": token,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("board settings", () => {
  it("starts from two agents and high planner thinking", () => {
    const db = new ZelioDb(":memory:");
    expect(db.getBoardSettings()).toEqual({ maxAgents: 2, plannerThinking: "high" });
  });

  it("saves a partial patch and keeps the other value", () => {
    const db = new ZelioDb(":memory:");
    db.setBoardSettings({ maxAgents: 4 });
    expect(db.getBoardSettings()).toEqual({ maxAgents: 4, plannerThinking: "high" });
    db.setBoardSettings({ plannerThinking: "low" });
    expect(db.getBoardSettings()).toEqual({ maxAgents: 4, plannerThinking: "low" });
  });

  it("serves and validates the settings API", async () => {
    const { app, token } = setup();
    const initial = await request(app, "/api/settings", token);
    expect(initial.status).toBe(200);
    expect(((await initial.json()) as { settings: unknown }).settings).toEqual({
      maxAgents: 2,
      plannerThinking: "high",
    });

    const saved = await request(app, "/api/settings", token, "PUT", { maxAgents: 5 });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { settings: { maxAgents: number } }).settings.maxAgents).toBe(
      5,
    );

    const again = await request(app, "/api/settings", token);
    expect(
      ((await again.json()) as { settings: { plannerThinking: string } }).settings.plannerThinking,
    ).toBe("high");

    expect((await request(app, "/api/settings", token, "PUT", { maxAgents: 7 })).status).toBe(400);
    expect(
      (await request(app, "/api/settings", token, "PUT", { plannerThinking: "turbo" })).status,
    ).toBe(400);
    expect((await request(app, "/api/settings", token, "PUT", {})).status).toBe(400);
  });

  it("refuses a per-turn thinking value it does not know", async () => {
    const { app, token } = setup();
    const response = await request(app, "/api/orchestrator/intent", token, "POST", {
      text: "add a digest",
      thinking: "extra-crispy",
    });
    expect(response.status).toBe(400);
  });

  it("passes the capture's thinking level to the planner turn", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const seen: unknown[] = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      mergePollMs: 0,
      // The injectable planner is the seam: no harness, but the same planTurn.
      plan: ((...args: unknown[]) => {
        seen.push(args[10]);
        return Promise.resolve({ reply: "", questions: [], cards: [] });
      }) as never,
    });

    const response = await request(app, "/api/orchestrator/intent", token, "POST", {
      text: "add a digest",
      thinking: "low",
    });
    expect(response.status).toBe(200);
    // The intake asks nothing here, so the draft runs too; both get the turn's level.
    expect(seen).toEqual(["low", "low"]);
  });

  it("caps the intake at medium, and leaves the draft at the turn's level", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const seen: unknown[] = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      mergePollMs: 0,
      plan: ((...args: unknown[]) => {
        seen.push(args[6]);
        seen.push(args[10]);
        return Promise.resolve({ reply: "", questions: [], cards: [] });
      }) as never,
    });

    const response = await request(app, "/api/orchestrator/intent", token, "POST", {
      text: "add a digest",
      thinking: "high",
    });
    expect(response.status).toBe(200);
    // Each pass records its mode and its level: the intake first, then the draft.
    expect(seen).toEqual(["intake", "medium", "new-task", "high"]);
  });
});
