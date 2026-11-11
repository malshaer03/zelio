import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { PlannerSession } from "../src/orchestrator/session.js";
import {
  BUDGET_STEER,
  buildPrompt,
  DEFAULT_INTAKE_TOOL_BUDGET,
  DEFAULT_NEW_TASK_TOOL_BUDGET,
  DEFAULT_TOOL_BUDGET,
  DRAFT_WITH_RESEARCH_TOOL_BUDGET,
  hasPlanBlock,
  renderBudget,
  researchComplete,
  resolvePlannerBudget,
  resolveToolBudget,
  runOrchestrator,
  runPlannerSession,
} from "../src/orchestrator/runtime.js";
import type { PlanMode, TurnStatus } from "../src/orchestrator/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7480;
const HOST = `127.0.0.1:${PORT}`;
const FIXTURE = fileURLToPath(new URL("./fixtures/tool-hungry-harness.mjs", import.meta.url));

const intent = async (budget: number) => {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: PORT, harness: FIXTURE, plannerToolBudget: budget });

  const response = await app.request(`http://${HOST}/api/orchestrator/intent`, {
    method: "POST",
    headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
    body: JSON.stringify({ text: "add title search to the board" }),
  });
  expect(response.status).toBe(200);

  const body = (await response.json()) as {
    conversation: { plan: { reply: string; cards: unknown[] } };
  };
  const [turn] = db.listPlannerTurns(1);
  return { plan: body.conversation.plan, turn: turn! };
};

/**
 * The budget is one number and two mechanisms: a prompt that spends it, and a
 * process that cannot ignore it. Both are pinned here, because a ceiling that
 * only exists in prose is a request.
 */
describe("the planner's tool budget", () => {
  it("says the number in the prompt, and says nothing when it is off", () => {
    expect(renderBudget(DEFAULT_TOOL_BUDGET)).toContain(`tool-calls="${DEFAULT_TOOL_BUDGET}"`);
    expect(renderBudget(DEFAULT_TOOL_BUDGET)).toContain(
      `You have ${DEFAULT_TOOL_BUDGET} tool calls`,
    );
    // The ceiling is room, not a quota: a simple card should stop early.
    expect(renderBudget(DEFAULT_TOOL_BUDGET)).toContain("A ceiling is not a target");
    expect(renderBudget(0)).toBe("");
  });

  it("puts the budget at the end of the turn's prompt", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "digests" }],
      "",
      null,
      [],
      null,
      "new-task",
      7,
    );
    expect(prompt).toContain('<budget tool-calls="7">');
    expect(prompt.indexOf("<budget")).toBeGreaterThan(prompt.indexOf("<new-task>"));
  });

  it("reads a configured budget, and refuses a typo instead of running unbounded", () => {
    expect(resolveToolBudget(undefined, "ZELIO_PLANNER_BUDGET", 10)).toBe(10);
    expect(resolveToolBudget("  ", "ZELIO_PLANNER_BUDGET", 10)).toBe(10);
    expect(resolveToolBudget("12", "ZELIO_PLANNER_BUDGET", 10)).toBe(12);
    expect(resolveToolBudget("0", "ZELIO_PLANNER_BUDGET", 10)).toBe(0);
    expect(() => resolveToolBudget("ten", "ZELIO_PLANNER_BUDGET", 10)).toThrow(/whole number/);
    expect(() => resolveToolBudget("-1", "ZELIO_PLANNER_BUDGET", 10)).toThrow(/whole number/);
    expect(() => resolveToolBudget("2.5", "ZELIO_PLANNER_BUDGET", 10)).toThrow(/whole number/);
  });

  it("gives the wizard more room, and keeps the doors' budgets independent", () => {
    // The chat can read across turns; the wizard cannot.
    expect(resolvePlannerBudget(undefined)).toBe(DEFAULT_TOOL_BUDGET);
    expect(resolvePlannerBudget("new-task")).toBe(DEFAULT_NEW_TASK_TOOL_BUDGET);
    // An explicit budget (CLI flag or test) still wins for both.
    expect(resolvePlannerBudget(undefined, 4)).toBe(4);
    expect(resolvePlannerBudget("new-task", 4)).toBe(4);

    vi.stubEnv("ZELIO_PLANNER_BUDGET", "5");
    vi.stubEnv("ZELIO_NEW_TASK_BUDGET", "40");
    try {
      expect(resolvePlannerBudget(undefined)).toBe(5);
      expect(resolvePlannerBudget("new-task")).toBe(40);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("knows a usable block from prose that only looks like one", () => {
    expect(hasPlanBlock('```json\n{"reply":"ok","questions":[],"cards":[]}\n```')).toBe(true);
    expect(hasPlanBlock("I could not find anything.")).toBe(false);
    expect(hasPlanBlock('```json\n{"cards": [}\n```')).toBe(false);
    expect(hasPlanBlock("```json\n[1,2]\n```")).toBe(false);
  });

  it("steers at the limit and the turn still produces a card", async () => {
    const { plan, turn } = await intent(4);

    expect(plan.reply).toBe("steered");
    expect(plan.cards).toHaveLength(1);
    expect(turn.ok).toBe(true);
    expect(turn.tool_budget).toBe(4);
    expect(turn.capped).toBe("steer");
    // The steer is written when the fourth call starts; a couple may be in
    // flight on the pipe, but the turn cannot be the 40-call turn any more.
    expect(turn.tool_calls).toBeLessThan(4 + 4);
  });

  it("reports the tools it ran as a trace the panel can fold open", async () => {
    const statuses: TurnStatus[] = [];
    await runOrchestrator({
      repoRoot: process.cwd(),
      messages: [{ role: "user", content: "add title search to the board" }],
      command: FIXTURE,
      budget: 4,
      onStatus: (status) => statuses.push(status),
    });

    const trace = statuses.at(-1)?.actions ?? [];
    expect(trace.length).toBeGreaterThan(0);
    expect(trace.at(-1)).toMatchObject({
      tool: "read",
      name: "Read",
      state: "done",
    });
    expect(trace.at(-1)?.detail).toMatch(/^src\/file-\d+\.ts$/);
    // The live row is visible while it runs, not only once it has finished.
    expect(statuses.some((status) => status.actions?.some((row) => row.state === "running"))).toBe(
      true,
    );
  });

  it("stops a planner that ignores the steer, and wraps up in the same process", async () => {
    const { plan, turn } = await intent(2);

    // No block was written before the abort, so the wrap-up wrote it — from the
    // conversation the process still had, without a second repo tour.
    expect(plan.reply).toBe("wrapped-up");
    expect(plan.cards).toHaveLength(1);
    expect(turn.ok).toBe(true);
    expect(turn.capped).toBe("hard");
    expect(turn.tool_calls).toBeLessThan(2 + 4 + 2);
  });
});

describe("the intake and research budgets", () => {
  it("gives the intake pass no calls, and the draft twelve or six with research", () => {
    expect(DEFAULT_INTAKE_TOOL_BUDGET).toBe(0);
    expect(DEFAULT_NEW_TASK_TOOL_BUDGET).toBe(12);
    expect(DRAFT_WITH_RESEARCH_TOOL_BUDGET).toBe(6);

    expect(resolvePlannerBudget("intake")).toBe(0);
    expect(resolvePlannerBudget("new-task")).toBe(12);
    expect(resolvePlannerBudget("new-task", undefined, true)).toBe(6);
    expect(resolvePlannerBudget("intake", 3, true)).toBe(0);
    expect(resolvePlannerBudget("new-task", undefined, false)).toBe(12);
  });

  it("keeps the short draft budget only when every scout answered", () => {
    const answered = { question: "q", answer: "src/a.ts:1", error: null, durationMs: 1 };
    expect(researchComplete([answered, answered])).toBe(true);
    expect(researchComplete([])).toBe(false);
    // One failed or timed-out scout leaves a hole the draft has to read for itself.
    expect(researchComplete([answered, { ...answered, answer: "", error: "spawn failed" }])).toBe(
      false,
    );
    expect(
      researchComplete([
        answered,
        { ...answered, error: "timed out after 90s; answer is partial" },
      ]),
    ).toBe(false);
    expect(researchComplete([answered, { ...answered, answer: "  " }])).toBe(false);
  });

  it("steers the intake with its own message, and the draft with the shared one", async () => {
    const steers = async (mode: PlanMode) => {
      const sent: string[] = [];
      const session: PlannerSession = {
        events: (async function* () {
          yield { type: "tool_start", tool: "read", args: { path: "a" }, label: "Reading a" };
          yield { type: "settled" };
          yield { type: "exit", code: 0, stderr: "", timedOut: false };
        })(),
        steer: (text) => sent.push(text),
        interrupt: () => {},
        prompt: () => {},
        close: () => {},
        abort: () => {},
        aborted: false,
      };
      await runPlannerSession(session, { budget: 1, mode, timeoutMs: 5_000 });
      return sent;
    };

    await expect(steers("intake")).rejects.toThrow("intake attempted a tool call");
    expect(await steers("new-task")).toEqual([BUDGET_STEER]);
  });

  it("reads the env overrides per door, and an explicit budget still wins", () => {
    vi.stubEnv("ZELIO_INTAKE_BUDGET", "7");
    vi.stubEnv("ZELIO_NEW_TASK_BUDGET", "9");
    try {
      expect(resolvePlannerBudget("intake")).toBe(0);
      expect(resolvePlannerBudget("new-task", undefined, true)).toBe(9);
      expect(resolvePlannerBudget(undefined)).toBe(DEFAULT_TOOL_BUDGET);
      expect(resolvePlannerBudget("intake", 2)).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
