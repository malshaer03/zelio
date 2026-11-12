import { describe, expect, it, vi } from "vitest";

import { PLAN_TURN_CLIENT_WAIT_MS, PLAN_TURN_DEADLINE_MS } from "../src/limits.js";
import {
  buildPrompt,
  CLOCK_STEER,
  clockSteerDelay,
  renderClock,
  runOrchestrator,
  runPlannerSession,
} from "../src/orchestrator/runtime.js";
import type { PlannerRequest, PlannerSession } from "../src/orchestrator/session.js";
import type { AgentEvent } from "../src/run/types.js";

const exit: AgentEvent = { type: "exit", code: 0, stderr: "", timedOut: false };
const block = '```json\n{"reply":"ok","questions":[],"cards":[]}\n```';

/** A planner that is still thinking until the test lets it finish or aborts it. */
function slowSession(calls: string[], finishAfterMs: number | null): PlannerSession {
  let resolve!: () => void;
  const stopped = new Promise<void>((done) => (resolve = done));
  if (finishAfterMs !== null) setTimeout(resolve, finishAfterMs);
  return {
    events: (async function* () {
      await stopped;
      if (calls.includes("abort")) {
        yield { type: "exit", code: 1, stderr: "", timedOut: true } as AgentEvent;
        return;
      }
      yield { type: "text", text: block } as AgentEvent;
      yield { type: "settled" } as AgentEvent;
      yield exit;
    })(),
    steer: (text) => calls.push(text === CLOCK_STEER ? "clock-steer" : "steer"),
    interrupt: () => calls.push("interrupt"),
    prompt: () => calls.push("prompt"),
    close: () => calls.push("close"),
    abort: () => {
      calls.push("abort");
      resolve();
    },
    aborted: false,
  };
}

describe("the planner's wall clock", () => {
  it("says the seconds in the prompt, and nothing when there is no clock", () => {
    expect(renderClock(170_000)).toContain('<clock seconds="170">');
    expect(renderClock(170_000)).toContain("about 35 seconds left");
    expect(renderClock(0)).toBe("");
    expect(renderClock(Number.NaN)).toBe("");
  });

  it("puts the clock in the draft prompt but not in the intake's", () => {
    const messages = [{ role: "user" as const, content: "digests" }];
    const draft = buildPrompt(messages, "", null, [], null, "new-task", 2, null, [], [], 90_000);
    const intake = buildPrompt(messages, "", null, [], null, "intake", 0, null, [], [], 90_000);
    expect(draft).toContain('<clock seconds="90">');
    expect(intake).not.toContain("<clock");
  });

  it("hands the server's deadline to the client with room to spare", () => {
    expect(PLAN_TURN_DEADLINE_MS).toBeLessThan(PLAN_TURN_CLIENT_WAIT_MS);
  });

  it("warns a short pass at its midpoint instead of at once", () => {
    expect(clockSteerDelay(170_000)).toBe(135_000);
    expect(clockSteerDelay(20_000)).toBe(10_000);
  });

  it("asks for the block in the last 35 seconds and does not move the abort", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const run = runPlannerSession(slowSession(calls, null), {
        timeoutMs: 100_000,
        systemPrompt: "s",
        prompt: "p",
      });
      const settled = run.then(
        () => "done",
        (error: Error) => error.message,
      );

      await vi.advanceTimersByTimeAsync(64_900);
      expect(calls).not.toContain("clock-steer");
      await vi.advanceTimersByTimeAsync(200);
      expect(calls).toContain("clock-steer");
      expect(calls).not.toContain("abort");

      // The limit itself is untouched: the turn still gets every second.
      await vi.advanceTimersByTimeAsync(35_000);
      expect(calls).toContain("abort");
      await expect(settled).resolves.toBe("the orchestrator timed out");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays quiet when the block is already written, and for the intake", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const quick = runPlannerSession(slowSession(calls, 1_000), {
        timeoutMs: 10_000,
        systemPrompt: "s",
        prompt: "p",
      });
      await vi.advanceTimersByTimeAsync(1_000);
      await quick;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).not.toContain("clock-steer");

      const intakeCalls: string[] = [];
      const intake = runPlannerSession(slowSession(intakeCalls, 9_000), {
        timeoutMs: 10_000,
        mode: "intake",
        systemPrompt: "s",
        prompt: "p",
      });
      await vi.advanceTimersByTimeAsync(9_000);
      await intake;
      expect(intakeCalls).not.toContain("clock-steer");
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells a real draft turn the clock it was given", async () => {
    const seen: PlannerRequest[] = [];
    const planner = (request: PlannerRequest): PlannerSession => {
      seen.push(request);
      return slowSession([], 0);
    };
    await runOrchestrator({
      repoRoot: ".",
      messages: [{ role: "user", content: "add search", kind: "message" } as never],
      mode: "new-task",
      timeoutMs: 60_000,
      budget: 2,
      planner,
    });
    expect(seen[0]?.timeoutMs).toBe(60_000);
    expect(seen[0]?.prompt).toContain('<clock seconds="60">');
  });
});
