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
      thinking: "high",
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
        features: { apps: false, hooks: false, multi_agent: false },
        mcp_servers: {
          personal: { enabled: false },
          workspace: { enabled: false },
        },
        plugins: {
          _default: { enabled: false },
          personal: { enabled: false },
          managed: { enabled: false },
        },
      },
    });
    expect(sent.find((request) => request.method === "config/read")?.params).toEqual({
      cwd: process.cwd(),
      includeLayers: false,
    });
    expect(String(start?.params?.baseInstructions)).toContain(
      "On Codex you have a read-only shell",
    );
    expect(sent.some((request) => request.method === "turn/steer")).toBe(true);
    expect(sent.find((request) => request.method === "turn/start")?.params).toMatchObject({
      effort: "high",
    });
  });

  it("disables available tools for an intake instead of only requesting that it avoid them", async () => {
    const capture = configure("planner", "1");
    const session = createCodexPlanner(fixture)({
      cwd: process.cwd(),
      systemPrompt: "INTAKE",
      prompt: "ask questions",
      id: "intake-1",
      noTools: true,
      timeoutMs: 5_000,
    });

    for await (const event of session.events) {
      if (event.type === "settled" || event.type === "exit") {
        session.close();
        break;
      }
    }

    const sent = requests(capture);
    const config = sent.find((request) => request.method === "thread/start")?.params?.config;
    expect(config).toMatchObject({
      web_search: "disabled",
      features: {
        apps: false,
        hooks: false,
        multi_agent: false,
        shell_tool: false,
        view_image: false,
      },
    });
    expect(
      String(sent.find((request) => request.method === "thread/start")?.params?.baseInstructions),
    ).toContain("This turn has no shell, web search");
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
      thinking: "high",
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
      thinking: "high",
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
    expect(turns.map((turn) => turn.params?.effort)).toEqual(["high", "low"]);
  });
});
