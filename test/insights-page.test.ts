// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * Only `/api/*` is stubbed. `metrics` is the reply to /api/metrics: a body with
 * status 200 for a read that works, or an error status for one that fails.
 */
function stubApi(metrics: { status: number; body: unknown }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), window.location.href).pathname;
      switch (path) {
        case "/api/me":
          return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
        case "/api/snapshot":
          return json({
            rev: 1,
            tickets: [],
            runs: {},
            costs: {},
            turnStatus: null,
            runStatuses: [],
            serverTime: new Date().toISOString(),
          });
        case "/api/profiles":
          return json({ profiles: [] });
        case "/api/orchestrator":
          return json({ conversation: { messages: [], plan: null } });
        case "/api/workflows":
          return json({ workflows: {} });
        case "/api/settings":
          return json({
            settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true },
          });
        case "/api/repo":
          return json({ name: "zelio", indexing: false, index: null });
        case "/api/voice":
          return json({
            ready: false,
            bin: "",
            server: "",
            model: "",
            canPrepare: false,
            reason: null,
          });
        case "/api/setup":
          return json({
            setup: { version: 1, harness: "pi", effectiveHarness: "pi", completedAt: null },
          });
        case "/api/metrics":
          return json(metrics.body, metrics.status);
        default:
          return json({});
      }
    }),
  );
}

/** The value text of one insight tile, or null when the page has no such tile. */
function tileValue(name: string): string | null {
  const found = document.querySelector<HTMLElement>(`[data-insight-tile="${name}"]`);
  return found ? (found.textContent ?? "") : null;
}

/** The Insights page through App, reached the way a person reaches it: the rail or the hash. */
describe("the Insights page, through App", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/insights";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const mount = async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("How the crew is doing"), {
      timeout: 15_000,
    });
  };

  it("shows Planner p50, Runs and Spend with the metrics cost, and no Planner p90 tile", async () => {
    stubApi({ status: 200, body: { cost: 2.5 } });
    await mount();

    await vi.waitFor(() => expect(tileValue("spend")).toBe("$2.50"));
    expect(tileValue("planner-p50")).toBe("—");
    expect(tileValue("runs")).toBe("—");
    expect(tileValue("planner-p90")).toBeNull();
    expect(container.textContent).not.toContain("Slow turn");
    expect(container.querySelector("[data-insights-error]")).toBeNull();
  });

  it("shows the error when the metrics read fails and still renders the remaining tiles", async () => {
    stubApi({ status: 500, body: { error: "boom" } });
    await mount();

    await vi.waitFor(() =>
      expect(container.textContent).toContain("could not load insights (500)"),
    );
    expect(tileValue("spend")).toBe("—");
    expect(tileValue("planner-p50")).toBe("—");
    expect(tileValue("runs")).toBe("—");
    expect(tileValue("planner-p90")).toBeNull();
    expect(container.textContent).not.toContain("Slow turn");
  });
});
