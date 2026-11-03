import { describe, expect, it } from "vitest";

import {
  actionDetail,
  actionName,
  closeActions,
  finishAction,
  MAX_ACTION_OUTPUT,
  MAX_ACTIONS,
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

describe("the trace a turn accumulates", () => {
  it("adds a running row and closes the one before it", () => {
    let actions = start([], "read", "Reading README.md");
    actions = start(actions, "bash", "Running pnpm test");

    expect(actions).toHaveLength(2);
    expect(actions[0]).toMatchObject({ name: "Read", state: "done" });
    expect(actions[0]?.output).toBeUndefined();
    expect(actions[1]).toMatchObject({ name: "Bash", state: "running", detail: "pnpm test" });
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
