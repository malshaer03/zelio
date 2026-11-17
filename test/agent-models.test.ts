import { afterEach, describe, expect, it, vi } from "vitest";
import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { memorySetupStore } from "../src/setup/config.js";

const db = new ZelioDb(":memory:");
const token = "test-token";
const port = 7450;
const base = `http://127.0.0.1:${port}`;

afterEach(() => vi.restoreAllMocks());

function request(app: ReturnType<typeof createApp>, path: string, body?: unknown) {
  return app.request(`${base}${path}`, {
    method: body === undefined ? "GET" : "PUT",
    headers: {
      host: `127.0.0.1:${port}`,
      origin: base,
      "x-zelio-token": token,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("machine setup API", () => {
  it("reports the machine harness with no model and has no way to save one", async () => {
    const setup = memorySetupStore({ harness: "codex" });
    const app = createApp({ db, token, port, setup });
    db.updateProfile("developer", {
      model: "gpt-6-luna",
      harness: "codex",
      extraPrompt: "keep this",
    });
    const beforeSave = db.listProfiles();

    expect(await (await request(app, "/api/setup")).json()).toStrictEqual({
      setup: { harness: "codex", completedAt: null, effectiveHarness: "codex" },
    });
    expect((await request(app, "/api/setup", { model: "gpt-6-astra" })).status).toBe(404);
    expect(db.listProfiles()).toEqual(beforeSave);
    expect(db.getProfile("developer")).toMatchObject({
      model: "gpt-6-luna",
      harness: "codex",
      extraPrompt: "keep this",
    });
  });

  it("discovers models for the selected harness by default and for an explicit override", async () => {
    const listModels = vi.fn(async (command: string) => ({
      models: [`${command}-model`],
      error: null,
    }));
    const app = createApp({
      db,
      token,
      port,
      setup: memorySetupStore({ harness: "codex" }),
      listModels,
    });
    expect(await (await request(app, "/api/agent-models")).json()).toMatchObject({
      harness: "codex",
      models: ["codex-model"],
    });
    expect(await (await request(app, "/api/agent-models?harness=custom")).json()).toMatchObject({
      harness: "custom",
      models: ["custom-model"],
    });
    expect(listModels).toHaveBeenCalledWith("codex");
    expect(listModels).toHaveBeenCalledWith("custom");
  });
});
