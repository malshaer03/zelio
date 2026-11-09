import { describe, expect, it } from "vitest";

import { runPlannerSession } from "../src/orchestrator/runtime.js";
import type { PlannerSession } from "../src/orchestrator/session.js";
import type { AgentEvent } from "../src/run/types.js";

const tool = (name: string, path: string): AgentEvent => ({
  type: "tool_start",
  tool: name,
  args: { path },
  label: "Reading " + path,
});

const exit = (code = 0): AgentEvent => ({
  type: "exit",
  code,
  stderr: "",
  timedOut: false,
});

function fakeSession(events: AgentEvent[], calls: string[]): PlannerSession {
  return {
    events: (async function* () {
      for (const event of events) yield event;
    })(),
    steer: (text) => calls.push("steer:" + text.slice(0, 12)),
    interrupt: () => calls.push("interrupt"),
    prompt: () => calls.push("prompt"),
    close: () => calls.push("close"),
    abort: () => calls.push("abort"),
    aborted: false,
  };
}

describe("planner session loop", () => {
  it("steers at the budget and closes after a completed turn", async () => {
    const calls: string[] = [];
    const session = fakeSession(
      [tool("read", "a"), tool("grep", "b"), { type: "settled" }, exit()],
      calls,
    );

    await runPlannerSession(session, {
      budget: 2,
      timeoutMs: 5_000,
      command: "fake",
      systemPrompt: "system",
      prompt: "prompt",
    });

    expect(calls[0]).toMatch(/^steer:/);
    expect(calls).toContain("close");
  });

  it("interrupts past the budget and asks for a wrap-up", async () => {
    const calls: string[] = [];
    const session = fakeSession(
      [
        tool("read", "a"),
        tool("read", "b"),
        tool("read", "c"),
        tool("read", "d"),
        tool("read", "e"),
        tool("read", "f"),
        { type: "settled" },
        { type: "settled" },
        exit(),
      ],
      calls,
    );

    await runPlannerSession(session, {
      budget: 2,
      timeoutMs: 5_000,
      command: "fake",
      systemPrompt: "system",
      prompt: "prompt",
    });

    expect(calls).toContain("interrupt");
    expect(calls).toContain("prompt");
    expect(calls).toContain("close");
  });
});
