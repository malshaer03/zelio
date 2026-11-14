import { describe, expect, it, vi } from "vitest";

import { PLAN_TURN_CLIENT_WAIT_MS, PLAN_TURN_DEADLINE_MS } from "../src/limits.js";
import {
  buildPrompt,
  CLOCK_STEER,
  CLOCK_WRAPUP,
  clockSteerDelay,
  clockStopDelay,
  renderClock,
  runOrchestrator,
  runPlannerSession,
} from "../src/orchestrator/runtime.js";
import type { TurnStats } from "../src/orchestrator/runtime.js";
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

/**
 * A planner that keeps thinking until it is interrupted, then settles; given
 * the wrap-up prompt it writes the block. The events are pushed as the loop
 * calls in, the way a harness answers its commands.
 */
function wrappableSession(calls: string[]): PlannerSession {
  const queue: AgentEvent[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  const push = (...events: AgentEvent[]) => {
    queue.push(...events);
    wake?.();
  };
  return {
    events: (async function* () {
      for (;;) {
        if (queue.length === 0) {
          if (done) return;
          // oxlint-disable-next-line no-await-in-loop
          await new Promise<void>((resolve) => (wake = resolve));
          wake = null;
          continue;
        }
        const event = queue.shift() as AgentEvent;
        yield event;
        if (event.type === "exit") return;
      }
    })(),
    steer: (text) => calls.push(text === CLOCK_STEER ? "clock-steer" : "steer"),
    interrupt: () => {
      calls.push("interrupt");
      push({ type: "settled" } as AgentEvent);
    },
    prompt: (text) => {
      calls.push(text === CLOCK_WRAPUP ? "clock-wrapup" : "prompt");
      push({ type: "text", text: block } as AgentEvent, { type: "settled" } as AgentEvent);
    },
    close: () => {
      calls.push("close");
      done = true;
      push(exit);
    },
    abort: () => {
      calls.push("abort");
      done = true;
      push({ type: "exit", code: 1, stderr: "", timedOut: true } as AgentEvent);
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

  it("stops a pass near its end, keeping its last quarter when it is short", () => {
    expect(clockStopDelay(170_000)).toBe(150_000);
    expect(clockStopDelay(20_000)).toBe(15_000);
    expect(clockStopDelay(170_000)).toBeGreaterThan(clockSteerDelay(170_000));
  });

  it("stops a turn with no block before the deadline and gets the card from what it read", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      let stats: TurnStats | null = null;
      const run = runPlannerSession(wrappableSession(calls), {
        timeoutMs: 100_000,
        systemPrompt: "s",
        prompt: "p",
        onStats: (measured) => (stats = measured),
      });

      await vi.advanceTimersByTimeAsync(80_100);
      // Warned at 65s, stopped at 80s, written without tools well inside 100s.
      expect(calls).toEqual(["clock-steer", "interrupt", "clock-wrapup", "close"]);
      await expect(run).resolves.toContain('"cards":[]');
      expect(calls).not.toContain("abort");
      expect(stats!.capped).toBe("clock");
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns a card written before the clock ran out instead of a timeout", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      // The block is written early, but the process keeps going until it is aborted.
      const session = slowSession(calls, null);
      const events = session.events;
      session.events = (async function* () {
        yield { type: "text", text: block } as AgentEvent;
        yield* events;
      })();
      const run = runPlannerSession(session, { timeoutMs: 10_000, systemPrompt: "s", prompt: "p" });
      const settled = run.then(
        (text) => text,
        (error: Error) => error.message,
      );

      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toContain("abort");
      // A turn that already wrote its card is neither warned nor stopped.
      expect(calls).not.toContain("clock-steer");
      expect(calls).not.toContain("interrupt");
      await expect(settled).resolves.toContain('"cards":[]');
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports failed-turn stats once and keeps partial output on timeout", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const session = slowSession(calls, null);
      const events = session.events;
      session.events = (async function* () {
        yield { type: "text", text: "partial draft" } as AgentEvent;
        yield* events;
      })();
      const measured: TurnStats[] = [];
      const run = runPlannerSession(session, {
        timeoutMs: 10_000,
        systemPrompt: "s",
        prompt: "p",
        onStats: (stats) => measured.push(stats),
      });
      const settled = expect(run).rejects.toMatchObject({
        kind: "timeout",
        output: "partial draft",
      });

      await vi.advanceTimersByTimeAsync(10_000);
      await settled;
      expect(measured).toHaveLength(1);
      expect(measured[0]?.outputChars).toBe("partial draft".length);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports stats once when the harness event stream throws", async () => {
    const measured: TurnStats[] = [];
    const session: PlannerSession = {
      events: (async function* () {
        yield { type: "text", text: "partial" } as AgentEvent;
        throw new Error("fixture stream failed");
      })(),
      steer() {},
      interrupt() {},
      prompt() {},
      close() {},
      abort() {},
      aborted: false,
    };

    await expect(
      runPlannerSession(session, {
        timeoutMs: 10_000,
        systemPrompt: "s",
        prompt: "p",
        onStats: (stats) => measured.push(stats),
      }),
    ).rejects.toThrow("fixture stream failed");
    expect(measured).toHaveLength(1);
    expect(measured[0]?.outputChars).toBe("partial".length);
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
