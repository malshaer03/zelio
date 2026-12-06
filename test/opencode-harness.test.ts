import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { handoffCommand, handoffHarness } from "../src/run/handoff.js";
import {
  checkHarnessAuth,
  listHarnessModels,
  modelFitsHarness,
  parseOpencodeModels,
} from "../src/run/harnesses.js";
import { createPlanner } from "../src/orchestrator/codex-session.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7421;
const HOST = `127.0.0.1:${PORT}`;
const resolveOpencode = async () => "/tmp/opencode";

describe("OpenCode harness", () => {
  it("is signed in when any provider is stored or read from the environment", async () => {
    const auth = await checkHarnessAuth("opencode", {
      resolve: resolveOpencode,
      opencodeAuthList: async () =>
        "DeepSeek  API key          stored\nGoogle    GEMINI_API_KEY   environment\n",
    });
    expect(auth).toEqual({ ok: true, method: "none" });
  });

  it("is not signed in with no provider, or when the CLI fails", async () => {
    const empty = await checkHarnessAuth("opencode", {
      resolve: resolveOpencode,
      opencodeAuthList: async () => "\n",
    });
    expect(empty).toMatchObject({
      ok: false,
      message: expect.stringContaining("opencode auth login"),
    });
    const failed = await checkHarnessAuth("opencode", {
      resolve: resolveOpencode,
      opencodeAuthList: async () => {
        throw new Error("spawn opencode ENOENT");
      },
    });
    expect(failed.ok).toBe(false);
  });

  it("lists provider/model ids and reads the default from its config", async () => {
    const list = await listHarnessModels("/Users/me/.opencode/bin/opencode", {
      listOpencode: async () =>
        "deepseek/deepseek-flash\nopencode/big-pickle\n\nWARN something\ndeepseek/deepseek-flash\n",
      env: { XDG_CONFIG_HOME: "/cfg" },
      readSettings: (path) =>
        path === "/cfg/opencode/opencode.json" ? { model: "opencode/big-pickle" } : undefined,
    });
    expect(list).toEqual({
      models: ["deepseek/deepseek-flash", "opencode/big-pickle"],
      error: null,
      defaultModel: "opencode/big-pickle",
    });
  });

  it("reports a failed model listing without throwing", async () => {
    const list = await listHarnessModels("opencode", {
      listOpencode: async () => {
        throw new Error("opencode models exited 1");
      },
      readSettings: () => undefined,
    });
    expect(list).toEqual({ models: [], error: "opencode models exited 1", defaultModel: null });
  });

  it("accepts a model by its full id or its id within a provider", () => {
    const listed = parseOpencodeModels("deepseek/deepseek-flash\n");
    expect(modelFitsHarness("opencode", "deepseek/deepseek-flash", listed)).toBe(true);
    expect(modelFitsHarness("opencode", "deepseek-flash", listed)).toBe(true);
    expect(modelFitsHarness("opencode", "gpt-6", listed)).toBe(false);
  });
});

describe("OpenCode handoff", () => {
  const base = {
    worktree: "/repo/.zelio/T-1",
    ticketId: "T-1",
    boardUrl: "http://127.0.0.1:7410",
    token: "tok",
    brief: "Pick it up",
  };

  it("hands an OpenCode run off by its session, with the brief as --prompt", () => {
    expect(handoffHarness("/Users/me/.opencode/bin/opencode")).toBe("opencode");
    const command = handoffCommand({ ...base, harness: "opencode", session: "ses_abc" });
    expect(command).toBe(
      "cd '/repo/.zelio/T-1' && ZELIO_TICKET_ID='T-1' ZELIO_BOARD_URL='http://127.0.0.1:7410' " +
        "ZELIO_TICKET_TOKEN='tok' opencode --session 'ses_abc' --prompt 'Pick it up'",
    );
  });

  it("starts a fresh OpenCode session when the run left none", () => {
    expect(handoffCommand({ ...base, harness: "opencode", session: null })).toMatch(
      / opencode --prompt 'Pick it up'$/,
    );
  });
});

describe("OpenCode as the planner", () => {
  it("builds an OpenCode planner session for an opencode command", () => {
    expect(createPlanner("/Users/me/.opencode/bin/opencode")).toBeTypeOf("function");
  });

  it("saves OpenCode as the board's planner harness", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT });
    const saved = await app.request(`http://${HOST}/api/settings`, {
      method: "PUT",
      headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
      body: JSON.stringify({ plannerHarness: "opencode" }),
    });
    expect(saved.status).toBe(200);
    expect(db.getBoardSettings().plannerHarness).toBe("opencode");
  });
});
