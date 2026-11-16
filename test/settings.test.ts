import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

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
    expect(db.getBoardSettings()).toEqual({
      maxAgents: 2,
      plannerThinking: "high",
      testsFirstEnabled: false,
      plannerChoiceEnabled: true,
    });
  });

  it("saves a partial patch and keeps the other value", () => {
    const db = new ZelioDb(":memory:");
    db.setBoardSettings({ maxAgents: 4 });
    expect(db.getBoardSettings()).toEqual({
      maxAgents: 4,
      plannerThinking: "high",
      testsFirstEnabled: false,
      plannerChoiceEnabled: true,
    });
    db.setBoardSettings({ plannerThinking: "low", testsFirstEnabled: false });
    expect(db.getBoardSettings()).toEqual({
      maxAgents: 4,
      plannerThinking: "low",
      testsFirstEnabled: false,
      plannerChoiceEnabled: true,
    });
  });

  it("persists the planner-choice switch across a board restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "zelio-settings-"));
    const file = join(directory, "board.sqlite");
    try {
      const db = new ZelioDb(file);
      try {
        db.setBoardSettings({ plannerChoiceEnabled: true });
      } finally {
        db.close();
      }

      const restarted = new ZelioDb(file);
      try {
        expect(restarted.getBoardSettings().plannerChoiceEnabled).toBe(true);
        restarted.setBoardSettings({ plannerChoiceEnabled: false });
      } finally {
        restarted.close();
      }

      const again = new ZelioDb(file);
      try {
        expect(again.getBoardSettings().plannerChoiceEnabled).toBe(false);
      } finally {
        again.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("remembers the New Task planner harness and model across a restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "zelio-planner-choice-"));
    const file = join(directory, "board.sqlite");
    try {
      const db = new ZelioDb(file);
      db.setBoardSettings({ plannerHarness: "claude", plannerModel: "sonnet" });
      db.close();
      const restarted = new ZelioDb(file);
      try {
        expect(restarted.getBoardSettings()).toMatchObject({
          plannerHarness: "claude",
          plannerModel: "sonnet",
          plannerChoiceEnabled: true,
        });
      } finally {
        restarted.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("saves the planner-choice switch through the API and refuses a non-boolean", async () => {
    const { app, token, db } = setup();
    const initial = await request(app, "/api/settings", token);
    expect(
      ((await initial.json()) as { settings: { plannerChoiceEnabled: boolean } }).settings
        .plannerChoiceEnabled,
    ).toBe(true);

    const turnedOn = await request(app, "/api/settings", token, "PUT", {
      plannerChoiceEnabled: true,
    });
    expect(turnedOn.status).toBe(200);
    expect(
      ((await turnedOn.json()) as { settings: { plannerChoiceEnabled: boolean } }).settings
        .plannerChoiceEnabled,
    ).toBe(true);
    expect(db.getBoardSettings().plannerChoiceEnabled).toBe(true);

    const refused = await request(app, "/api/settings", token, "PUT", {
      plannerChoiceEnabled: "true",
    });
    expect(refused.status).toBe(400);
    expect(db.getBoardSettings().plannerChoiceEnabled).toBe(true);
  });

  it("saves a selected planner harness and model through the API", async () => {
    const { app, token, db } = setup();
    const response = await request(app, "/api/settings", token, "PUT", {
      plannerHarness: "codex",
      plannerModel: "gpt-6-sol",
    });
    expect(response.status).toBe(200);
    expect(db.getBoardSettings()).toMatchObject({
      plannerHarness: "codex",
      plannerModel: "gpt-6-sol",
      plannerChoiceEnabled: true,
    });
    const refused = await request(app, "/api/settings", token, "PUT", {
      plannerHarness: "sh -c echo unsafe",
      plannerModel: "gpt-6-sol",
    });
    expect(refused.status).toBe(400);
    expect(db.getBoardSettings().plannerHarness).toBe("codex");
  });

  it("persists the tests-first choice across a board restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "zelio-settings-"));
    const file = join(directory, "board.sqlite");
    try {
      const db = new ZelioDb(file);
      try {
        db.setBoardSettings({ testsFirstEnabled: false });
      } finally {
        db.close();
      }

      const restarted = new ZelioDb(file);
      try {
        expect(restarted.getBoardSettings().testsFirstEnabled).toBe(false);
      } finally {
        restarted.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("serves and validates the settings API", async () => {
    const { app, token } = setup();
    const initial = await request(app, "/api/settings", token);
    expect(initial.status).toBe(200);
    expect(((await initial.json()) as { settings: unknown }).settings).toEqual({
      maxAgents: 2,
      plannerThinking: "high",
      testsFirstEnabled: false,
      plannerChoiceEnabled: true,
      testsFirstForcedOff: false,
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
    const turnedOff = await request(app, "/api/settings", token, "PUT", {
      testsFirstEnabled: false,
    });
    expect(
      ((await turnedOff.json()) as { settings: { testsFirstEnabled: boolean } }).settings
        .testsFirstEnabled,
    ).toBe(false);
    expect(
      (await request(app, "/api/settings", token, "PUT", { testsFirstEnabled: "false" })).status,
    ).toBe(400);
  });

  it("reports an explicit app override as an effective forced-off setting", async () => {
    const db = new ZelioDb(":memory:");
    db.setBoardSettings({ testsFirstEnabled: true });
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, mergePollMs: 0, testsFirstEnabled: false });
    const response = await request(app, "/api/settings", token);
    expect(
      (
        (await response.json()) as {
          settings: { testsFirstEnabled: boolean; testsFirstForcedOff: boolean };
        }
      ).settings,
    ).toMatchObject({
      testsFirstEnabled: false,
      testsFirstForcedOff: true,
    });
    expect(db.getBoardSettings().testsFirstEnabled).toBe(true);
  });

  it("reports environment-forced off while keeping the saved preference", async () => {
    vi.stubEnv("ZELIO_TESTS_FIRST", "off");
    try {
      const db = new ZelioDb(":memory:");
      db.setBoardSettings({ testsFirstEnabled: true });
      const token = generateToken();
      const app = createApp({ db, token, port: PORT, mergePollMs: 0 });
      const response = await request(app, "/api/settings", token);
      expect(
        (
          (await response.json()) as {
            settings: { testsFirstEnabled: boolean; testsFirstForcedOff: boolean };
          }
        ).settings,
      ).toMatchObject({
        testsFirstEnabled: false,
        testsFirstForcedOff: true,
      });
      expect(db.getBoardSettings().testsFirstEnabled).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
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
    // No linked repo, so no intake: the one draft pass gets the turn's level.
    expect(seen).toEqual(["low"]);
  });

  it("caps the intake at medium, and leaves the draft at the turn's level", async () => {
    const db = new ZelioDb(":memory:");
    // The intake only runs when a linked repo gives it something to decide.
    db.addRepo({ name: "cloud", root: tmpdir() });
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
