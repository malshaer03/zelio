import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  checkHarnessAuth,
  checkHarnessVersion,
  detectHarnesses,
  listHarnessModels,
} from "../src/run/harnesses.js";
import { loadSetup, saveSetup } from "../src/setup/config.js";

describe("machine setup config", () => {
  it("round-trips setup and defaults a malformed file", () => {
    const file = join(tmpdir(), `zelio-setup-${randomUUID()}.json`);
    expect(loadSetup(file)).toEqual({
      version: 1,
      harness: "",
      model: "",
      plannerModel: "",
      developerModel: "",
      modelChosen: false,
      completedAt: null,
    });

    saveSetup({ harness: "codex", modelChosen: false }, file);
    expect(loadSetup(file)).toMatchObject({ harness: "codex", modelChosen: false });

    writeFileSync(file, "not json");
    expect(loadSetup(file).harness).toBe("");
  });

  it("marks a saved non-empty model as chosen", () => {
    const file = join(tmpdir(), `zelio-setup-${randomUUID()}.json`);
    saveSetup({ harness: "codex" }, file);
    saveSetup({ model: "gpt-6-astra" }, file);
    expect(loadSetup(file)).toMatchObject({
      harness: "codex",
      model: "gpt-6-astra",
      modelChosen: true,
      plannerModel: "gpt-6-astra",
      developerModel: "gpt-6-astra",
    });
  });

  it("keeps planner and developer model choices separate while reading legacy files", () => {
    const file = join(tmpdir(), `zelio-setup-${randomUUID()}.json`);
    writeFileSync(file, JSON.stringify({ version: 1, harness: "codex", model: "legacy" }));
    expect(loadSetup(file)).toMatchObject({ plannerModel: "legacy", developerModel: "legacy" });
    saveSetup({ plannerModel: "planner", developerModel: "developer", modelChosen: true }, file);
    expect(loadSetup(file)).toMatchObject({ plannerModel: "planner", developerModel: "developer" });
  });
});

describe("harness registry", () => {
  it("detects an installed harness, a missing harness and a version", async () => {
    const detected = await detectHarnesses({
      resolve: async (id) => (id === "pi" ? "/tmp/pi" : null),
      version: async () => "1.4.0",
    });
    expect(detected).toEqual([
      { id: "pi", label: "pi", command: "pi", installed: true, version: "1.4.0" },
      { id: "codex", label: "Codex", command: "codex", installed: false, version: null },
    ]);
  });

  it("parses both Codex login methods and rejects a signed-out Codex", async () => {
    await expect(
      checkHarnessAuth("codex", {
        loginStatus: async () => ({ stdout: "Logged in using an API key", stderr: "" }),
      }),
    ).resolves.toEqual({ ok: true, method: "api-key" });
    await expect(
      checkHarnessAuth("codex", {
        loginStatus: async () => ({ stdout: "", stderr: "Logged in using ChatGPT\n" }),
      }),
    ).resolves.toEqual({ ok: true, method: "chatgpt" });
    await expect(
      checkHarnessAuth("codex", {
        loginStatus: async () => ({ stdout: "Not logged in", stderr: "" }),
      }),
    ).resolves.toMatchObject({ ok: false });
  });

  it("treats pi as ready without a Zelio-managed login", async () => {
    await expect(checkHarnessAuth("pi")).resolves.toEqual({ ok: true, method: "none" });
  });

  it("checks the Codex version floor", () => {
    expect(checkHarnessVersion("codex-cli 0.150.1")).toBe(true);
    expect(checkHarnessVersion("codex-cli 0.149.9")).toBe(false);
    expect(checkHarnessVersion(null)).toBe(false);
  });

  it("keeps pi model discovery on --list-models and Codex on model/list", async () => {
    const calls: string[] = [];
    await listHarnessModels("/tmp/pi", {
      listFlag: async () => {
        calls.push("flag");
        return { models: ["p1"], error: null };
      },
    });
    await listHarnessModels("/tmp/codex", {
      listCodex: async () => {
        calls.push("codex");
        return { models: ["c1"], error: null };
      },
    });
    expect(calls).toEqual(["flag", "codex"]);
  });

  it("reports Codex discovery as unwired until the client is injected", async () => {
    await expect(listHarnessModels("/tmp/codex")).resolves.toEqual({
      models: [],
      error: "Codex model discovery is not wired yet",
    });
  });
});
