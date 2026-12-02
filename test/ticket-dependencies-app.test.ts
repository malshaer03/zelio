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

const card = (id: string, title: string, depends_on?: string[]) => ({
  id,
  title,
  goal: `Finish ${title}`,
  out_of_scope: "Everything else",
  acceptance: `${title} passes its check`,
  likely_files: ["README.md"],
  verify: [],
  context: [],
  rationale: "",
  assumed: [],
  decided: [],
  ...(depends_on ? { depends_on } : {}),
});

const ticket = (id: string, title: string, patch: Record<string, unknown> = {}) => ({
  ...card(id, title),
  attachments: [],
  state: "in_progress",
  profile: null,
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  confirmed_at: "2026-12-01T00:00:00Z",
  ...patch,
});

/** Reached the way a person reaches it: render App. Stubs stop at `/api/*`. */
describe("dependent tickets through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let tickets: Array<Record<string, unknown>>;
  let created: Array<Record<string, unknown>>;
  let writes: Array<{ path: string; body: Record<string, unknown> }>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    tickets = [];
    created = [];
    writes = [];
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), window.location.href);
        const path = url.pathname;
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (init?.method === "POST") writes.push({ path, body });
        if (path === "/api/orchestrator/intent") {
          return json({
            conversation: {
              id: "s1",
              messages: [],
              plan: {
                reply: "Three cards.",
                questions: [],
                // The dependent card is listed before one it waits for.
                cards: [
                  card("c1", "Add the store"),
                  card("c3", "Add the page", ["c1", "c2"]),
                  card("c2", "Add the route"),
                ],
              },
            },
          });
        }
        if (path === "/api/tickets" && init?.method === "POST") {
          created.push(body);
          const saved = ticket(`T-${created.length}`, String(body.title), { state: "proposed" });
          return json({ ticket: saved }, 201);
        }
        if (path === "/api/tickets/T-3") {
          return json({ ticket: tickets[2], comments: [], run: null });
        }
        if (path.endsWith("/diff")) return json({ files: [], additions: 0, deletions: 0 });
        if (/^\/api\/tickets\/T-\d\/(confirm|transition)$/.test(path)) {
          return json({ ticket: ticket(path.split("/")[3]!, "moved") });
        }
        switch (path) {
          case "/api/me":
            return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
          case "/api/snapshot":
            return json({
              rev: 1,
              tickets,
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
            return json({ settings: { maxAgents: 2, plannerThinking: "high" } });
          case "/api/repo":
            return json({ name: "zelio", indexing: false, index: null });
          case "/api/repos":
            return json({ home: { name: "zelio", root: "/work/zelio" }, repos: [] });
          case "/api/voice":
            return json({ ready: false, canPrepare: false, reason: null });
          case "/api/setup":
            return json({ setup: { harness: "codex", effectiveHarness: "codex" } });
          case "/api/agent-models":
            return json({ harness: "codex", models: [], error: null });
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

  const open = async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("To Do"), { timeout: 15_000 });
  };

  const buttonNamed = (name: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent === name);

  it("creates the draft's tickets with their dependencies as ticket ids", async () => {
    await open();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    const field = document.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(field, "A page backed by a store and a route");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await vi.waitFor(() => expect(buttonNamed("Confirm")).toBeTruthy(), { timeout: 15_000 });

    await act(async () => {
      buttonNamed("Confirm")!.click();
    });
    await vi.waitFor(
      () => expect(writes.some((write) => write.path === "/api/orchestrator/confirmed")).toBe(true),
      { timeout: 15_000 },
    );

    expect(created.map((body) => [body.title, body.depends_on])).toEqual([
      ["Add the store", undefined],
      ["Add the route", undefined],
      ["Add the page", ["T-1", "T-2"]],
    ]);
    expect(
      writes.filter((write) => write.path.endsWith("/confirm")).map((write) => write.path),
    ).toEqual(["/api/tickets/T-1/confirm", "/api/tickets/T-2/confirm", "/api/tickets/T-3/confirm"]);
  });

  it("names what a waiting ticket needs in its panel, and starts it on request", async () => {
    tickets = [
      ticket("T-1", "Add the store"),
      ticket("T-2", "Add the route"),
      ticket("T-3", "Add the page", { state: "todo", depends_on: ["T-1", "T-2"] }),
    ];
    await open();
    const waitingCard = () =>
      document.querySelector<HTMLElement>('[aria-label="Open T-3 timeline"]');
    await vi.waitFor(() => expect(waitingCard()).toBeTruthy(), { timeout: 15_000 });
    await act(async () => {
      waitingCard()!.click();
    });

    const waiting = () => document.querySelector("[data-ticket-waiting]");
    await vi.waitFor(() => expect(waiting()).toBeTruthy(), { timeout: 15_000 });
    expect(waiting()!.textContent).toContain("T-1 Add the store");
    expect(waiting()!.textContent).toContain("T-2 Add the route");

    await act(async () => {
      buttonNamed("Start now")!.click();
    });
    await vi.waitFor(
      () =>
        expect(writes).toContainEqual({
          path: "/api/tickets/T-3/transition",
          body: { to: "queued" },
        }),
      { timeout: 15_000 },
    );
  });
});
