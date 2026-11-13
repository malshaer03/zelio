// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TurnStatus } from "../src/orchestrator/types.js";
import type { AgentAction, RunStatus } from "../src/run/types.js";
import { RunActivity } from "../src/web/components/run-activity.js";
import { ActionIcon, ActionList, ToolIcon, TurnLine } from "../src/web/components/turn-line.js";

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

/** The `· 1h 2m 5s` tail of a rendered line, whichever component wrote it. */
const elapsedOf = (html: string) => html.match(/· (\d+[hms][^<]*)</)?.[1];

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

  it("reads the same elapsed text as a finished run for the same span", () => {
    vi.useFakeTimers();
    try {
      const now = new Date("2024-01-01T00:00:00Z").getTime();
      vi.setSystemTime(now);
      const spans = [45_000, 125_000, 3_725_000];

      for (const span of spans) {
        const live = renderToStaticMarkup(
          createElement(TurnLine, { status: status({ startedAt: now - span }) }),
        );
        const run: RunStatus = {
          ticketId: "T-123",
          runId: "run1",
          label: "Reading src/server/app.ts",
          tool: "read",
          startedAt: now - span,
          endedAt: now,
          phase: "done",
        };
        const finished = renderToStaticMarkup(createElement(RunActivity, { run }));

        // A run does not change format when it stops: the live line and the
        // finished line say the same thing about the same span.
        expect(elapsedOf(live)).toBeDefined();
        expect(elapsedOf(live)).toBe(elapsedOf(finished));
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

const trace = (actions?: AgentAction[]) =>
  renderToStaticMarkup(createElement(ActionList, { actions }));

describe("action icons", () => {
  it("uses state overrides and tool icons, with a wrench for unknown tools", () => {
    const markup = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(element);
    expect(
      markup(createElement(ActionIcon, { action: action({ tool: "read", state: "done" }) })),
    ).toContain("lucide-file-text");
    expect(
      markup(createElement(ActionIcon, { action: action({ tool: "grep", state: "done" }) })),
    ).toContain("lucide-search");
    expect(
      markup(createElement(ActionIcon, { action: action({ tool: "bash", state: "done" }) })),
    ).toContain("lucide-terminal");
    expect(markup(createElement(ActionIcon, { action: action({ state: "running" }) }))).toContain(
      "animate-spin",
    );
    expect(markup(createElement(ActionIcon, { action: action({ state: "failed" }) }))).toContain(
      "lucide-circle-x",
    );
    expect(markup(createElement(ToolIcon, { tool: "unknown" }))).toContain("lucide-wrench");
  });

  it("tells a timed out check from a failed one, by icon and by word", () => {
    const timedOut = trace([
      action({ tool: "check", name: "Check", state: "timed_out", endedAt: Date.now() }),
    ]);
    expect(timedOut).toContain("lucide-timer-off");
    expect(timedOut).toContain("Timed out");
    expect(timedOut).not.toContain("Failed");
    expect(timedOut).not.toContain("lucide-circle-x");

    const failed = trace([
      action({ tool: "check", name: "Check", state: "failed", endedAt: Date.now() }),
    ]);
    expect(failed).toContain("lucide-circle-x");
    expect(failed).toContain("Failed");

    expect(
      renderToStaticMarkup(
        createElement(ActionIcon, { action: action({ tool: "check", state: "done" }) }),
      ),
    ).toContain("lucide-list-checks");
  });
});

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

// The scroller the ticket names: the list inside the actions fold.
const scroller = () => {
  const list = document.querySelector<HTMLOListElement>("details[data-actions] > ol");
  if (!list) throw new Error("the action trace is not on the page");
  return list;
};

// happy-dom does no layout, so the box the browser would measure is stated
// plainly: this is where the trace overflows, and by how much.
const measure = (list: HTMLOListElement, scrollHeight: number, clientHeight: number) => {
  Object.defineProperty(list, "scrollHeight", { value: scrollHeight, configurable: true });
  Object.defineProperty(list, "clientHeight", { value: clientHeight, configurable: true });
};

// Where the person's own scrolling reaches the component: the position, then
// the scroll event a real wheel or trackpad would fire.
const scrollTo = (list: HTMLOListElement, top: number) => {
  list.scrollTop = top;
  act(() => {
    list.dispatchEvent(new Event("scroll"));
  });
};

const rows = (n: number, prefix = "a") =>
  Array.from({ length: n }, (_, index) =>
    action({
      id: `${prefix}${index + 1}`,
      detail: `pnpm test --run ${index + 1}`,
      startedAt: 0,
    }),
  );

describe("the action trace while a run updates", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const mount = (actions: AgentAction[]) => {
    act(() => {
      root.render(createElement(ActionList, { actions }));
    });
  };

  it("keeps the newest row in view as actions are appended", () => {
    mount(rows(5));
    const list = scroller();
    measure(list, 400, 120);

    mount(rows(6));

    // The list was scrolled to its end, which is where the newest row sits.
    expect(list.scrollTop).toBe(list.scrollHeight);
    expect(list.scrollTop).toBe(400);

    measure(list, 460, 120);
    mount(rows(7));
    expect(list.scrollTop).toBe(460);
  });

  it("keeps following after the trace reaches its row cap", () => {
    // The trace keeps the last twelve rows. Once it is full the count stops
    // changing, while the rows underneath keep rolling; depending on the length
    // alone stopped the scroll exactly then.
    mount(rows(12));
    const list = scroller();
    measure(list, 900, 120);

    // A full trace replaces its tail without growing: same length, new array.
    list.scrollTop = 0;
    mount(rows(12));
    expect(list.scrollTop).toBe(900);

    // The next rollover keeps the tail in view too.
    list.scrollTop = 0;
    measure(list, 940, 120);
    mount(rows(12, "b"));
    expect(list.scrollTop).toBe(940);
  });

  it("stops following when scrolled up and resumes at the bottom", () => {
    mount(rows(5));
    const list = scroller();
    measure(list, 400, 120);

    // Reading the tail is following; a new row still lands in view.
    scrollTo(list, 280);
    mount(rows(6));
    expect(list.scrollTop).toBe(400);

    // Scrolling up is the person saying "hold still".
    scrollTo(list, 60);
    measure(list, 440, 120);
    mount(rows(7));
    expect(list.scrollTop).toBe(60);

    // Back at the bottom, the trace follows again.
    scrollTo(list, 320);
    measure(list, 480, 120);
    mount(rows(8));
    expect(list.scrollTop).toBe(480);
  });

  it("leaves a trace too short to overflow exactly where it is", () => {
    mount(rows(2));
    const list = scroller();
    measure(list, 80, 120);

    mount(rows(3));

    // Nothing to follow: no scroll position is invented for a list that fits.
    expect(list.scrollTop).toBe(0);
  });

  it("leaves a fold the person closed alone", () => {
    mount(rows(5));
    const list = scroller();
    measure(list, 400, 120);
    // Following first, so closing — not a missing position — is what stops it.
    mount(rows(6));
    expect(list.scrollTop).toBe(400);

    const fold = document.querySelector<HTMLDetailsElement>("details[data-actions]");
    if (!fold) throw new Error("the actions fold is not on the page");
    act(() => {
      fold.open = false;
      fold.dispatchEvent(new Event("toggle"));
    });
    list.scrollTop = 0;

    measure(list, 460, 120);
    mount(rows(7));

    // A closed fold is not on screen, so there is nothing to scroll.
    expect(list.scrollTop).toBe(0);
  });
});
