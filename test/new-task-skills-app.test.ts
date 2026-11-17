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

const card = {
  id: "c1",
  title: "Rework the scheduler lock",
  goal: "Two runs never write the same worktree.",
  out_of_scope: "The allocator's ceiling.",
  acceptance: "Starting two runs on one ticket leaves one running and one refused.",
  likely_files: ["src/run/manager.ts"],
  verify: [{ label: "manager test", command: "pnpm test test/manager.test.ts" }],
  context: [],
  rationale: "",
  assumed: [],
  decided: [],
  thinking: "high",
  skills: [
    { id: "sk-frontend", name: "Frontend" },
    { id: "sk-caveman", name: "Caveman" },
  ],
};

/**
 * The skills the planner chose, reached the way a person reaches them: render
 * App, press `n`, describe the task, read the card. Stubs stop at `/api/*`.
 */
describe("New Task card skills through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let intents: Array<Record<string, unknown>>;
  let setups: Array<Record<string, unknown>>;
  let created: Array<Record<string, unknown>>;
  let listed: string[];

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    intents = [];
    setups = [];
    created = [];
    listed = [];
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    const setup = {
      version: 1,
      harness: "codex",
      model: "",
      plannerModel: "codex-small",
      developerModel: "",
      effectiveHarness: "codex",
      effectiveDeveloperModel: "",
      modelChosen: true,
      completedAt: null,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), window.location.href);
        const path = url.pathname;
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (path === "/api/setup" && init?.method === "PUT") {
          setups.push(body);
          Object.assign(setup, body);
          return json({ setup });
        }
        if (path === "/api/orchestrator/intent") {
          intents.push(body);
          return json({
            conversation: {
              id: "s1",
              messages: [],
              plan: { reply: "Here it is.", questions: [], cards: [card] },
            },
          });
        }
        if (path === "/api/tickets" && init?.method === "POST") {
          created.push(body);
          return json({ ticket: { ...body, id: "T-1", state: "proposed" } }, 201);
        }
        if (path === "/api/tickets/T-1/confirm") return json({ ticket: { id: "T-1" } });
        switch (path) {
          case "/api/agent-models": {
            const harness = url.searchParams.get("harness") ?? "";
            listed.push(harness);
            return json({ harness, models: ["codex-small", "codex-big"], error: null });
          }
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
            return json({
              profiles: [
                {
                  name: "developer",
                  harness: "",
                  model: "",
                  thinking: "low",
                  touchesRepo: true,
                  extraPrompt: "",
                },
              ],
            });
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
          case "/api/repos":
            return json({ home: { name: "zelio", root: "/work/zelio" }, repos: [] });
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
            return json({ setup });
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

  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector);
  const click = (element: Element) =>
    act(() => {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

  const open = async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("To Do"), { timeout: 15_000 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    // The chip starts on the saved planner model, and the list is the harness's.
    await vi.waitFor(
      () =>
        expect(
          button('button[aria-label="Planner: Codex, codex-small model, high effort"]'),
        ).toBeTruthy(),
      { timeout: 15_000 },
    );
    await vi.waitFor(() => expect(listed).toContain("codex"), { timeout: 15_000 });
  };

  const describeTask = async (text: string) => {
    const field = document.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await vi.waitFor(
      () => expect(document.querySelector('[data-testid="card-run"]')).toBeTruthy(),
      {
        timeout: 15_000,
      },
    );
  };

  it("shows the skills the planner chose and creates the ticket with the ones the person kept", async () => {
    await open();
    await describeTask("Restyle the board");

    const chips = document.querySelector('[data-testid="card-skills"]');
    expect(chips?.textContent).toContain("Frontend");
    expect(chips?.textContent).toContain("Caveman");

    click(button('button[aria-label="Remove skill Caveman"]')!);
    expect(document.querySelector('[data-testid="card-skills"]')?.textContent).not.toContain(
      "Caveman",
    );

    const confirm = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Confirm",
    )!;
    await act(async () => {
      confirm.click();
    });
    await vi.waitFor(() => expect(created).toHaveLength(1), { timeout: 15_000 });
    expect(created[0]!.skills).toEqual([{ id: "sk-frontend", name: "Frontend" }]);
  });
});
