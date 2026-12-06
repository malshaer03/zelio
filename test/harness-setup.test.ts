import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  checkHarnessAuth,
  checkPiProviderAuth,
  checkHarnessVersion,
  detectHarnesses,
  listHarnessModels,
  parseHarnessVersion,
} from "../src/run/harnesses.js";
import { loadSetup, saveSetup } from "../src/setup/config.js";

const resolveClaude = async () => "/tmp/claude";

describe("machine setup config", () => {
  it("round-trips the harness and defaults a malformed file", () => {
    const file = join(tmpdir(), `zelio-setup-${randomUUID()}.json`);
    expect(loadSetup(file)).toEqual({ version: 1, harness: "", completedAt: null });

    saveSetup({ harness: "codex" }, file);
    expect(loadSetup(file)).toEqual({ version: 1, harness: "codex", completedAt: null });

    writeFileSync(file, "not json");
    expect(loadSetup(file).harness).toBe("");
  });

  it("ignores model keys left in a file by an older version, and drops them on the next save", () => {
    const file = join(tmpdir(), `zelio-setup-${randomUUID()}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        harness: "codex",
        model: "legacy",
        plannerModel: "planner",
        developerModel: "sonnet",
        modelChosen: true,
        completedAt: "2026-11-09T10:00:00.000Z",
      }),
    );
    expect(loadSetup(file)).toStrictEqual({
      version: 1,
      harness: "codex",
      completedAt: "2026-11-09T10:00:00.000Z",
    });

    saveSetup({ harness: "claude" }, file);
    const onDisk = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(onDisk).toStrictEqual({
      version: 1,
      harness: "claude",
      completedAt: "2026-11-09T10:00:00.000Z",
    });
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
      { id: "claude", label: "Claude Code", command: "claude", installed: false, version: null },
      { id: "opencode", label: "OpenCode", command: "opencode", installed: false, version: null },
    ]);
  });

  it("detects Claude Code with the version from its tagged --version line", async () => {
    const detected = await detectHarnesses({
      resolve: async (id) => (id === "claude" ? "/tmp/claude" : null),
      version: async (command) =>
        parseHarnessVersion(command === "/tmp/claude" ? "2.1.311 (Claude Code)\n" : ""),
    });
    expect(detected.find((item) => item.id === "claude")).toEqual({
      id: "claude",
      label: "Claude Code",
      command: "claude",
      installed: true,
      version: "2.1.311",
    });
  });

  it("keeps the version word and strips only a trailing parenthesised tag", () => {
    expect(parseHarnessVersion("2.1.311 (Claude Code)\nmore")).toBe("2.1.311");
    expect(parseHarnessVersion("codex-cli 0.150.1\n")).toBe("codex-cli 0.150.1");
    expect(parseHarnessVersion("")).toBeNull();
  });

  it("accepts a signed-in Claude Code and reports how it signed in", async () => {
    const commands: string[] = [];
    const statusFor = (body: string) => async (command: string) => {
      commands.push(command);
      return body;
    };
    await expect(
      checkHarnessAuth("claude", {
        resolve: resolveClaude,
        claudeAuthStatus: statusFor(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" })),
      }),
    ).resolves.toEqual({ ok: true, method: "claude.ai" });
    await expect(
      checkHarnessAuth("claude", {
        resolve: resolveClaude,
        claudeAuthStatus: statusFor(JSON.stringify({ loggedIn: true, authMethod: "api_key" })),
      }),
    ).resolves.toEqual({ ok: true, method: "api-key" });
    expect(commands).toEqual(["/tmp/claude", "/tmp/claude"]);
  });

  it("rejects a logged-out, malformed, or failing Claude Code with the sign-in message", async () => {
    const message = "Claude Code is installed but not signed in. Run claude auth login.";
    await expect(
      checkHarnessAuth("claude", {
        resolve: resolveClaude,
        claudeAuthStatus: async () => JSON.stringify({ loggedIn: false }),
      }),
    ).resolves.toEqual({ ok: false, message });
    await expect(
      checkHarnessAuth("claude", {
        resolve: resolveClaude,
        claudeAuthStatus: async () => "not json",
      }),
    ).resolves.toEqual({ ok: false, message });
    await expect(
      checkHarnessAuth("claude", {
        resolve: resolveClaude,
        claudeAuthStatus: async () => {
          throw new Error("exit 1");
        },
      }),
    ).resolves.toEqual({ ok: false, message });
  });

  it("still refuses an authentication check for an unknown harness", async () => {
    await expect(checkHarnessAuth("gemini")).resolves.toEqual({
      ok: false,
      message: "Unsupported harness authentication check: gemini",
    });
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

  it("checks Claude and Codex authentication through pi, not external CLI status", async () => {
    const checked: string[] = [];
    await expect(
      checkPiProviderAuth({
        resolve: async () => "/tmp/pi",
        piAuthCheck: async (_command, model) => {
          checked.push(model);
          return model.startsWith("anthropic/") ? "ready" : "not_ready";
        },
      }),
    ).resolves.toMatchObject({ claude: { ok: true }, codex: { ok: false } });
    expect(checked).toEqual(["anthropic/claude-sonnet-4-5", "openai-codex/gpt-5"]);
  });

  it("does not accept external Codex CLI login as pi provider readiness", async () => {
    const result = await checkPiProviderAuth({
      resolve: async () => "/tmp/pi",
      piAuthCheck: async () => "not_ready",
      loginStatus: async () => ({ stdout: "Logged in using ChatGPT", stderr: "" }),
    });
    expect(result).toMatchObject({ claude: { ok: false }, codex: { ok: false } });
  });

  it("turns unsupported pi auth checks into actionable errors", async () => {
    await expect(
      checkPiProviderAuth({
        resolve: async () => "/tmp/pi",
        piAuthCheck: async () => {
          throw new Error("unsupported");
        },
      }),
    ).resolves.toMatchObject({
      claude: {
        ok: false,
        message: expect.stringContaining("ensure this pi version supports auth check"),
      },
      codex: {
        ok: false,
        message: expect.stringContaining("ensure this pi version supports auth check"),
      },
    });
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

  it("lists Claude Code's model aliases without asking the CLI", async () => {
    let asked = false;
    await expect(
      listHarnessModels("/usr/local/bin/claude", {
        listFlag: async () => {
          asked = true;
          return { models: [], error: "unexpected" };
        },
        env: {},
        home: "/nowhere",
        readSettings: () => undefined,
      }),
    ).resolves.toEqual({
      models: ["fable", "opus", "sonnet", "haiku"],
      error: null,
      defaultModel: null,
    });
    expect(asked).toBe(false);
  });

  it("names the model a harness runs with none, from its own settings", async () => {
    const files: Record<string, unknown> = {
      "/home/me/.claude/settings.json": { model: "sonnet" },
      "/home/me/.pi/agent/settings.json": { defaultProvider: "openai", defaultModel: "gpt-x" },
    };
    const deps = { env: {}, home: "/home/me", readSettings: (path: string) => files[path] };

    await expect(listHarnessModels("claude", deps)).resolves.toMatchObject({
      defaultModel: "sonnet",
    });
    await expect(
      listHarnessModels("claude", { ...deps, env: { ANTHROPIC_MODEL: "opus" } }),
    ).resolves.toMatchObject({ defaultModel: "opus" });
    await expect(
      listHarnessModels("pi", {
        ...deps,
        listFlag: async () => ({ models: ["openai/gpt-x"], error: null }),
      }),
    ).resolves.toEqual({ models: ["openai/gpt-x"], error: null, defaultModel: "openai/gpt-x" });
    await expect(
      listHarnessModels("pi", {
        ...deps,
        readSettings: () => undefined,
        listFlag: async () => ({ models: [], error: null }),
      }),
    ).resolves.toMatchObject({ defaultModel: null });
  });

  it("lists Codex models through the real client by default and reports a failed catalog as an error", async () => {
    const result = await listHarnessModels("/nonexistent/codex");
    expect(result.models).toEqual([]);
    expect(result.error).toEqual(expect.any(String));
  });
});
