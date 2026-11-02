import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { TurnStatus } from "../src/orchestrator/types.js";
import { addStep, TurnLine, TurnSteps } from "../src/web/components/turn-line.js";

const status = (over: Partial<TurnStatus> = {}): TurnStatus => ({
  label: "Reading src/server/app.ts",
  tool: "read",
  startedAt: Date.now() - 4200,
  ...over,
});

describe("the trace a turn leaves", () => {
  it("collapses a repeated label into one step", () => {
    // Six reads of the same file is one thing the turn did.
    const steps = addStep(addStep(["Reading a.ts"], "Reading a.ts"), "Reading a.ts");
    expect(steps).toEqual(["Reading a.ts"]);
  });

  it("keeps the order and forgets the oldest instead of growing forever", () => {
    let steps: string[] = [];
    for (const label of ["one", "two", "three", "four"]) steps = addStep(steps, label, 3);

    expect(steps).toEqual(["two", "three", "four"]);
  });

  it("ignores an empty label rather than recording a blank step", () => {
    expect(addStep(["Reading a.ts"], "")).toEqual(["Reading a.ts"]);
  });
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

const fold = (labels: string[]) =>
  renderToStaticMarkup(createElement(TurnSteps, { steps: labels }));

describe("the folded steps", () => {
  it("stays out of the way until it can say something new", () => {
    expect(fold([])).toBe("");
    expect(fold(["Reading a.ts"])).toBe("");
  });

  it("lists them once there is more than the line above shows", () => {
    const html = fold(["Thinking", "Reading a.ts", "Searching the repo for “digest”"]);

    expect(html).toContain("3 steps so far");
    expect(html).toContain("Reading a.ts");
    expect(html).toContain("Searching the repo for “digest”");
    // Folded by default: the live line is the answer, the list is the audit.
    expect(html).toContain("<details");
    expect(html).not.toContain("<details open");
  });
});
