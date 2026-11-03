import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { TurnStatus } from "../src/orchestrator/types.js";
import type { AgentAction } from "../src/run/types.js";
import { ActionList, TurnLine } from "../src/web/components/turn-line.js";

const status = (over: Partial<TurnStatus> = {}): TurnStatus => ({
  label: "Reading src/server/app.ts",
  tool: "read",
  startedAt: Date.now() - 4200,
  ...over,
});

const action = (over: Partial<AgentAction> = {}): AgentAction => ({
  id: "action-1",
  tool: "bash",
  name: "Bash",
  detail: "pnpm test",
  label: "Running pnpm test",
  state: "running",
  startedAt: Date.now() - 8000,
  ...over,
});

const line = (over: Partial<TurnStatus> | null = {}) =>
  renderToStaticMarkup(createElement(TurnLine, { status: over === null ? null : status(over) }));

describe("the line itself", () => {
  it("says what the tool is doing and how long the turn has run", () => {
    const html = line();

    expect(html).toContain("Reading src/server/app.ts");
    expect(html).toMatch(/· \d+s/);
  });

  it("says Thinking in the gap, rather than naming a phase", () => {
    expect(line({ label: "Thinking", tool: null })).toContain("Thinking");
  });

  it("prefers the fact the server owns: the map is being built", () => {
    const html = renderToStaticMarkup(
      createElement(TurnLine, { status: status(), indexing: true }),
    );

    // The harness has not started yet, so its last label would be a lie.
    expect(html).toContain("Indexing the repo");
    expect(html).not.toContain("Reading src/server/app.ts");
  });
});

const trace = (actions?: AgentAction[]) =>
  renderToStaticMarkup(createElement(ActionList, { actions }));

describe("the action trace", () => {
  it("stays out of the way until there is an action to show", () => {
    expect(trace()).toBe("");
    expect(trace([])).toBe("");
  });

  it("names the latest action in the fold and opens on the rows", () => {
    const html = trace([
      action({
        id: "a1",
        tool: "read",
        name: "Read",
        detail: "src/run/manager.ts",
        label: "Reading src/run/manager.ts",
        state: "done",
        endedAt: Date.now() - 5000,
      }),
      action({ id: "a2" }),
    ]);

    // Collapsed, the summary is the image's one line: what it is doing now.
    expect(html).toContain("2 actions");
    expect(html).toContain("pnpm test");
    expect(html).toMatch(/<details[^>]*\bopen/);
    // Open, each call is a row with its own tool, subject and state.
    expect(html).toContain("Read");
    expect(html).toContain("src/run/manager.ts");
    expect(html).toContain("Bash");
    expect(html).toContain("Running");
    expect(html).toMatch(/\d+s/);
  });

  it("keeps the output that explains a failed call, and only that", () => {
    const html = trace([
      action({
        id: "a1",
        tool: "bash",
        label: "Running pnpm test",
        state: "failed",
        endedAt: Date.now() - 1000,
        output: "FAIL src/run/manager.test.ts\nExpected 2, received 1",
      }),
      action({ id: "a2", tool: "read", name: "Read", detail: "src/db/db.ts", state: "done" }),
    ]);

    expect(html).toContain("Failed");
    expect(html).toContain("FAIL src/run/manager.test.ts");
    // Only the failed row carries an output block; the good read does not.
    expect(html.match(/<pre/g)?.length).toBe(1);
  });
});
