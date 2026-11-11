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
  it("saves a model choice and rejects invalid input", async () => {
    const setup = memorySetupStore({
      harness: "codex",
      developerModel: "gpt-dev",
      plannerModel: "gpt-plan",
      modelChosen: false,
    });
    const app = createApp({ db, token, port, setup });
    db.updateProfile("developer", {
      model: "gpt-6-luna",
      harness: "codex",
      extraPrompt: "keep this",
    });
    const beforeSave = db.listProfiles();
    expect(await (await request(app, "/api/setup")).json()).toMatchObject({
      setup: {
        harness: "codex",
        modelChosen: false,
        effectiveHarness: "codex",
        effectiveDeveloperModel: "gpt-dev",
      },
    });
    expect(
      await (
        await request(app, "/api/setup", {
          plannerModel: "claude-plan",
          developerModel: "claude-dev",
        })
      ).json(),
    ).toMatchObject({ setup: { modelChosen: true } });
    expect(db.listProfiles()).toEqual(
      beforeSave.map((profile) => ({ ...profile, model: "", harness: "" })),
    );
    expect(db.getProfile("developer")).toMatchObject({
      model: "",
      harness: "",
      extraPrompt: "keep this",
    });
    expect((await request(app, "/api/setup", { model: 123 })).status).toBe(400);
    expect((await request(app, "/api/setup", { model: "a".repeat(201) })).status).toBe(400);
    expect(db.listProfiles()).toEqual(
      beforeSave.map((profile) => ({ ...profile, model: "", harness: "" })),
    );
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
