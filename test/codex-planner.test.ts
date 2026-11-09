import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createCodexPlanner } from "../src/orchestrator/codex-session.js";
import { runPlannerSession } from "../src/orchestrator/runtime.js";

const fixture = join(process.cwd(), "test/fixtures/fake-codex-app-server.mjs");

function requests(file: string): { method?: string; params?: Record<string, unknown> }[] {
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> });
}

function configure(mode: string, tools: string): string {
  const capture = join(tmpdir(), "zelio-codex-planner-" + randomUUID() + ".jsonl");
  vi.stubEnv("CODEX_FIXTURE_MODE", mode);
  vi.stubEnv("CODEX_FIXTURE_TOOLS", tools);
  vi.stubEnv("CODEX_FIXTURE_CAPTURE", capture);
  return capture;
}

afterEach(() => vi.unstubAllEnvs());

describe("Codex planner session", () => {
  it("starts an ephemeral read-only thread and parses the plan", async () => {
    const capture = configure("planner", "2");
    const session = createCodexPlanner(fixture)({
      cwd: process.cwd(),
      systemPrompt: "PLANNER",
      prompt: "make a card",
      id: "plan-1",
      timeoutMs: 5_000,
    });

    const text = await runPlannerSession(session, {
      budget: 2,
      timeoutMs: 5_000,
      command: "codex",
      systemPrompt: "PLANNER",
      prompt: "make a card",
    });

    expect(text).toContain("Drafted.");
    const sent = requests(capture);
    const start = sent.find((request) => request.method === "thread/start");
    expect(start?.params).toMatchObject({
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      config: {
        web_search: "live",
        project_doc_max_bytes: 0,
        skills: { include_instructions: false, bundled: { enabled: false } },
      },
    });
    expect(String(start?.params?.baseInstructions)).toContain(
      "On Codex you have a read-only shell",
    );
    expect(sent.some((request) => request.method === "turn/steer")).toBe(true);
  });

  it.each([
    ["retry-error", "settled"],
    ["fatal-error", "exit"],
  ])("handles %s notifications", async (mode, ending) => {
    configure(mode, "1");
    const session = createCodexPlanner(fixture)({
      cwd: process.cwd(),
      systemPrompt: "PLANNER",
      prompt: "make a card",
      id: "plan-1",
      timeoutMs: 5_000,
    });

    let finished = false;
    for await (const event of session.events) {
      if (event.type !== "settled" && event.type !== "exit") continue;
      finished = true;
      expect(event.type).toBe(ending);
      if (event.type === "exit") expect(event).toMatchObject({ code: 1, stderr: "fixture error" });
      session.close();
      break;
    }
    expect(finished).toBe(true);
  });

  it("interrupts and sends the budget wrap-up on the same thread", async () => {
    const capture = configure("wrapup", "6");
    const session = createCodexPlanner(fixture)({
      cwd: process.cwd(),
      systemPrompt: "PLANNER",
      prompt: "make a card",
      id: "plan-1",
      timeoutMs: 5_000,
    });

    await runPlannerSession(session, {
      budget: 2,
      timeoutMs: 5_000,
      command: "codex",
      systemPrompt: "PLANNER",
      prompt: "make a card",
    });

    const sent = requests(capture);
    expect(sent.some((request) => request.method === "turn/interrupt")).toBe(true);
    const turns = sent.filter((request) => request.method === "turn/start");
    expect(turns).toHaveLength(2);
    const wrapUp = turns[1]?.params?.input as { type: string; text: string }[];
    expect(wrapUp[0]?.text).toContain("hit its tool budget");
  });
});
