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
        label: "Running pnpm typecheck",
        state: "failed",
        endedAt: Date.now() - 1000,
        output: "src/run/manager.ts(12,3): error TS2304: Cannot find name 'drain'.",
      }),
      action({ id: "a2", tool: "read", name: "Read", detail: "src/db/db.ts", state: "done" }),
    ]);

    expect(html).toContain("Failed");
    expect(html).toContain("Cannot find name");
    // Only the failed row carries an output block; the good read does not.
    expect(html.match(/<pre/g)?.length).toBe(1);
  });

  // A vitest failure names the test on a FAIL line, then the assertion body.
  const failedRun = [
    " FAIL  test/turn-line.test.ts > the action trace > names the broken test",
    "AssertionError: expected 'Bash' to contain 'the failing test'",
    " ❯ test/turn-line.test.ts:42:10",
    "",
    " FAIL  test/actions.test.ts > the trace > keeps output",
    "AssertionError: expected 2 to be 1",
    "",
    " Test Files  2 failed (2)",
  ].join("\n");

  it("names the failed tests on the row instead of printing the log", () => {
    const html = trace([
      action({
        id: "a1",
        tool: "bash",
        label: "Running pnpm test",
        state: "failed",
        endedAt: Date.now() - 1000,
        output: failedRun,
      }),
    ]);

    // The row is marked, and both names are on it, not buried in the log fold.
    expect(html).toContain("data-test-failed");
    const marked = html.slice(html.indexOf("data-test-failed"));
    const rowHtml = marked.slice(0, marked.lastIndexOf("</li>"));
    expect(rowHtml).toContain("names the broken test");
    expect(rowHtml).toContain("keeps output");
    // The names are summaries above their excerpts, so the row names them
    // without the log being printed inline.
    expect(rowHtml).toContain("names the broken test</summary>");
    expect(rowHtml).toContain("keeps output</summary>");
    expect(rowHtml.indexOf("names the broken test")).toBeLessThan(rowHtml.indexOf("<pre"));

    // Each name folds over its own excerpt, closed until asked for.
    expect(rowHtml.match(/<details(?![^>]*\bopen\b)[^>]*>/g)?.length).toBe(2);
    expect(rowHtml).toContain("AssertionError: expected");
    expect(rowHtml).toContain("expected 2 to be 1");

    // The same lines are not also printed inline outside those folds.
    expect(rowHtml.indexOf("<pre")).toBeGreaterThan(rowHtml.indexOf("<details"));
    expect(rowHtml.match(/<pre/g)?.length).toBe(2);
    expect(rowHtml).not.toContain("Test Files");
  });

  it("leaves a failure with no named test as the plain failed row it already was", () => {
    const html = trace([
      action({
        id: "a1",
        tool: "bash",
        label: "Running pnpm typecheck",
        state: "failed",
        endedAt: Date.now() - 1000,
        output: "src/run/actions.ts(12,3): error TS2304: Cannot find name 'drain'.",
      }),
    ]);

    expect(html).not.toContain("data-test-failed");
    expect(html).toContain("error TS2304");
    // The one fold is the row's own log, exactly as before test names existed.
    expect(html.match(/<details/g)?.length).toBe(2);
    expect(html.match(/<pre/g)?.length).toBe(1);
  });

  it("renders a failure with no output at all without marking it", () => {
    for (const output of [undefined, "", "  \n\t "] as const) {
      const html = trace([
        action({ id: "a1", state: "failed", endedAt: Date.now() - 1000, output }),
      ]);

      expect(html).not.toContain("data-test-failed");
      expect(html).toContain("Failed");
      expect(html).not.toContain("<pre");
    }
  });

  it("never marks a done row, even when its detail reads like a failure", () => {
    const html = trace([
      action({
        id: "a1",
        state: "done",
        endedAt: Date.now() - 1000,
        detail: failedRun.replace(/\n/g, " "),
      }),
    ]);

    expect(html).toContain("FAIL");
    expect(html).not.toContain("data-test-failed");
  });
});
