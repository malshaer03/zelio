// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

describe("New Task model identities through App", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), window.location.href);
        if (url.pathname === "/api/orchestrator/intent") {
          return json({
            conversation: {
              id: "task-session",
              messages: [],
              plan: {
                reply: "Ready to review.",
                plannerModel: "planner/current",
                questions: [],
                cards: [
                  {
                    id: "card-1",
                    title: "Add the widget",
                    goal: "The widget is available.",
                    out_of_scope: "Other components.",
                    acceptance: "The widget renders; a failed load shows an error.",
                    likely_files: ["src/widget.tsx"],
                    verify: [],
                    rationale: "Requested widget.",
                    assumed: [],
                    decided: [],
                    developer_model: "provider/efficient",
                  },
                ],
              },
            },
          });
        }
        switch (url.pathname) {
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
            return json({ conversation: { id: "panel", messages: [], plan: null } });
          case "/api/workflows":
            return json({ workflows: {} });
          case "/api/settings":
            return json({
              settings: {
                maxAgents: 2,
                plannerThinking: "high",
                developerModelMode: "auto",
                developerModel: "",
              },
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
              setup: {
                version: 1,
                harness: "pi",
                model: "",
                plannerModel: "planner/current",
                developerModel: "provider/fallback",
                effectiveHarness: "pi",
                effectiveDeveloperModel: "provider/fallback",
                modelChosen: true,
                completedAt: null,
              },
            });
          default:
            return json({});
        }
      }),
    );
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

  it("shows the planner beside thinking and the selected developer model on each draft", async () => {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("To Do"), { timeout: 15_000 });
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true })));
    await vi.waitFor(
      () => expect(container.querySelector('[aria-label^="Planner effort"]')).toBeTruthy(),
      { timeout: 15_000 },
    );
    expect(container.querySelector('[data-testid="planner-model"]')?.textContent).toContain(
      "planner/current",
    );

    const description = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Describe the task"]',
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(description, "Add a widget");
      description.dispatchEvent(new Event("input", { bubbles: true }));
      description.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("provider/efficient"), {
      timeout: 15_000,
    });
    expect(container.querySelector('[data-testid="planner-model-review"]')?.textContent).toContain(
      "planner/current",
    );
  });
});
