import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { createPlanner } from "../src/orchestrator/codex-session.js";
import { HarnessRuntime } from "../src/run/harness-runtime.js";
import type { AgentEvent } from "../src/run/types.js";

// The dispatch keys on the command's basename, so the fake CLI is linked in
// under the name `claude`.
const fixture = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const dirs: string[] = [];

function claudeCommand(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-claude-dispatch-"));
  dirs.push(dir);
  const link = join(dir, "claude");
  symlinkSync(fixture, link);
  return link;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("claude dispatch", () => {
  it("HarnessRuntime runs a command named claude through the Claude runtime", async () => {
    const run = new HarnessRuntime({ timeoutMs: 15_000 }).spawn(process.cwd(), "do the thing", {
      command: claudeCommand(),
      model: "haiku",
    });
    const seen: AgentEvent[] = [];
    for await (const event of run.events) seen.push(event);

    expect(seen.map((event) => event.type)).toContain("session");
    expect(seen.map((event) => event.type)).toContain("settled");
    expect(seen.at(-1)).toMatchObject({ type: "exit" });
  });

  it("HarnessRuntime lets the board seed the session id for claude", () => {
    expect(new HarnessRuntime().sessionIdFromHarness("/usr/local/bin/claude")).toBe(false);
  });

  it("createPlanner builds a Claude planner for a command named claude", async () => {
    const session = createPlanner(
      claudeCommand(),
      "haiku",
    )({
      cwd: process.cwd(),
      systemPrompt: "PLANNER",
      prompt: "plan it",
      id: "plan-1",
      timeoutMs: 15_000,
    });
    const seen: AgentEvent[] = [];
    for await (const event of session.events) {
      seen.push(event);
      if (event.type === "settled") session.close();
    }
    expect(seen.map((event) => event.type)).toContain("settled");
  });
});
