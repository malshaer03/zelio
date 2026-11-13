import { describe, expect, it } from "vitest";

import {
  actionDetail,
  actionName,
  checkActions,
  closeActions,
  failedTests,
  finishAction,
  MAX_ACTION_OUTPUT,
  MAX_ACTIONS,
  MAX_FAILED_TESTS,
  startAction,
} from "../src/run/actions.js";
import type { AgentAction } from "../src/run/types.js";

const start = (current: AgentAction[], tool = "bash", label = "Running pnpm test") =>
  startAction(current, { tool, label, detail: actionDetail(tool, { command: "pnpm test" }) });

describe("an action's own name and subject", () => {
  it("splits the tool from what it touched", () => {
    expect(actionName("bash")).toBe("Bash");
    expect(actionName(null)).toBe("Think");
    expect(actionName("web_search")).toBe("Web search");
    expect(actionDetail("bash", { command: "cd /repo/.zelio/worktrees/T-1 && pnpm test" })).toBe(
      "pnpm test",
    );
    expect(actionDetail("read", { path: "src/db/db.ts" })).toBe("src/db/db.ts");
  });

  it("keeps an unknown tool's own name instead of inventing one", () => {
    expect(actionName("apply_patch")).toBe("Apply patch");
    expect(actionDetail("apply_patch", {})).toBe("");
  });
});

describe("the tests a failed call names", () => {
  it("reads the name and the assertion out of vitest's failure lines", () => {
    const output = [
      "\u001b[31m FAIL \u001b[0m test/turn-line.test.ts > the trace > names the row",
      "AssertionError: expected 1 to be 2",
      "",
      " FAIL  test/actions.test.ts > the trace > keeps output",
      "AssertionError: expected 2 to be 1",
    ].join("\n");

    expect(failedTests(output)).toEqual([
      {
        name: "test/turn-line.test.ts > the trace > names the row",
        excerpt: "AssertionError: expected 1 to be 2",
      },
      {
        name: "test/actions.test.ts > the trace > keeps output",
        excerpt: "AssertionError: expected 2 to be 1",
      },
    ]);
  });

  it("says nothing about a compiler error or missing output", () => {
    expect(failedTests("src/run/actions.ts(12,3): error TS2304: Cannot find name 'x'.")).toEqual(
      [],
    );
    expect(failedTests("FAIL src/run/manager.test.ts")).toEqual([]);
    expect(failedTests(undefined)).toEqual([]);
    expect(failedTests("  \n\t ")).toEqual([]);
  });

  it("names at most a rowful of tests, with bounded excerpts", () => {
    const output = Array.from(
      { length: MAX_FAILED_TESTS + 2 },
      (_, index) => ` FAIL  test/a.test.ts > suite > case ${index}\n${"x".repeat(600)}`,
    ).join("\n");
    const tests = failedTests(output);

    expect(tests).toHaveLength(MAX_FAILED_TESTS);
    expect(tests[0]?.name).toContain("case 0");
    expect(tests[0]?.excerpt.endsWith("…")).toBe(true);
    expect(tests[0]?.excerpt.length).toBe(400);
  });
});

describe("the trace a turn accumulates", () => {
  it("adds a running row and closes the one before it", () => {
    let actions = start([], "read", "Reading README.md");
    actions = start(actions, "bash", "Running pnpm test");

    expect(actions).toHaveLength(2);
    expect(actions[0]).toMatchObject({ name: "Read", state: "done" });
    expect(actions[0]?.output).toBeUndefined();
    expect(actions[1]).toMatchObject({ name: "Bash", state: "running", detail: "pnpm test" });
  });

  it("keeps parallel calls live and finishes the matching call rather than its sibling", () => {
    let actions = startAction([], { tool: "bash", label: "fuzz", callId: "fuzz" });
    actions = startAction(actions, { tool: "bash", label: "analyze", callId: "analysis" });
    expect(actions.map((action) => action.state)).toEqual(["running", "running"]);
    actions = finishAction(actions, {
      callId: "analysis",
      isError: true,
      output: "analysis failure",
    });
    expect(actions[0]?.state).toBe("running");
    expect(actions[1]).toMatchObject({ state: "failed", output: "analysis failure" });
    actions = finishAction(actions, { callId: "fuzz", isError: false });
    expect(actions[0]).toMatchObject({ state: "done" });
    expect(actions[0]?.output).toBeUndefined();
    expect(actions[1]).toMatchObject({ state: "failed", output: "analysis failure" });
  });

  it("keeps output only for a failure, from the end where the cause is", () => {
    let actions = start([]);
    actions = finishAction(actions, { isError: true, output: "one\ntwo\nboom" });
    expect(actions[0]).toMatchObject({ state: "failed", output: "one\ntwo\nboom" });

    let ok = start([]);
    ok = finishAction(ok, { isError: false, output: "PASS 3 tests" });
    expect(ok[0]?.state).toBe("done");
    expect(ok[0]?.output).toBeUndefined();
  });

  it("bounds the output it keeps", () => {
    const long = `${"x".repeat(MAX_ACTION_OUTPUT + 200)}THE END`;
    const actions = finishAction(start([]), { isError: true, output: long });

    expect(actions[0]?.output?.length).toBe(MAX_ACTION_OUTPUT);
    expect(actions[0]?.output?.endsWith("THE END")).toBe(true);
  });

  it("forgets the oldest rows rather than growing without bound", () => {
    let actions: AgentAction[] = [];
    for (let i = 0; i < MAX_ACTIONS + 3; i += 1) {
      actions = startAction(actions, { tool: "read", label: `Reading ${i}`, detail: `${i}` });
    }

    expect(actions).toHaveLength(MAX_ACTIONS);
    expect(actions[0]?.detail).toBe("3");
  });

  it("stops a live row from claiming to run after the run ended", () => {
    const running = start([]);
    const cancelled = closeActions(running, "cancelled", 5_000);
    expect(cancelled[0]).toMatchObject({ state: "cancelled", endedAt: 5_000 });

    const failed = closeActions(running, "failed", 6_000, "the process died");
    expect(failed[0]).toMatchObject({ state: "failed", output: "the process died" });
  });
});

describe("checkActions", () => {
  const result = (over: Partial<Parameters<typeof checkActions>[1][number]> = {}) => ({
    label: "agent-run",
    command: "pnpm test test/agent-run.test.ts",
    passed: false,
    timedOut: false,
    output: "boom",
    durationMs: 1000,
    ...over,
  });

  it("marks a check the board stopped as timed out, not failed", () => {
    const [row] = checkActions([], [result({ timedOut: true, output: "still running" })]);
    expect(row).toMatchObject({ tool: "check", state: "timed_out", output: "still running" });
  });

  it("marks a nonzero exit as failed and a pass as done without output", () => {
    const rows = checkActions([], [result({ passed: true, output: "ok" }), result()]);
    expect(rows.map((row) => row.state)).toEqual(["done", "failed"]);
    expect(rows[0]?.output).toBeUndefined();
    expect(rows[1]?.output).toBe("boom");
  });
});
