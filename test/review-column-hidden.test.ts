// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import { REPO_FILTER_KEY } from "../src/web/lib/repos.js";
import type { Snapshot, State, Ticket } from "../src/web/lib/api.js";

function ticket(id: string, state: State, repo?: string): Ticket {
  return {
    id,
    title: `Ticket ${id}`,
    goal: "Goal",
    out_of_scope: "",
    acceptance: "- [ ] Works",
    likely_files: [],
    attachments: [],
    state,
    profile: "developer",
    thinking: "low",
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    pr_url: null,
    branch: null,
    repo,
    created_at: "2026-11-07T00:00:00.000Z",
    updated_at: "2026-11-07T00:01:00.000Z",
    confirmed_at: "2026-11-07T00:00:00.000Z",
  } as Ticket;
}

let tickets: Ticket[] = [];
let boardRev = 1;
let tickListeners: Array<() => void> = [];
let addedRepos: Array<{ name: string; root: string }> = [];

class QuietEventSource {
  addEventListener(type: string, listener: () => void): void {
    if (type === "tick") tickListeners.push(listener);
  }
  close(): void {}
}

function boardTick(): void {
  boardRev += 1;
  for (const listener of tickListeners) listener();
}

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

function snapshot(): Snapshot {
  return {
    rev: boardRev,
    tickets,
    runs: {},
    costs: {},
    turnStatus: null,
    runStatuses: [],
    serverTime: "2026-11-07T00:01:00.000Z",
  };
}

function apiResponse(input: RequestInfo | URL, init?: RequestInit): Response {
  const { pathname } = new URL(String(input), window.location.href);
  switch (pathname) {
    case "/api/me":
      return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
    case "/api/snapshot": {
      const etag = `"board-${boardRev}"`;
      if (new Headers(init?.headers).get("if-none-match") === etag) {
        return new Response(null, { status: 304, headers: { etag } });
      }
      return json(snapshot(), { etag });
    }
    case "/api/repos":
      return json({
        home: { name: "zelio", root: "/repos/zelio" },
        repos: addedRepos,
      });
    case "/api/profiles":
      return json({ profiles: [] });
    case "/api/orchestrator":
      return json({ conversation: { messages: [], plan: null } });
    case "/api/workflows":
      return json({ workflows: {} });
    case "/api/settings":
      return json({ settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true } });
    case "/api/repo":
      return json({ name: "zelio", indexing: false, index: null });
    default:
      throw new Error(`Unexpected API request: ${pathname}`);
  }
}

describe("desktop board hides the Review column when empty", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    tickets = [];
    boardRev = 1;
    tickListeners = [];
    addedRepos = [];
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.localStorage.clear();
    window.location.hash = "#/board";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => apiResponse(input, init)),
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  async function renderBoard(): Promise<void> {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => expect(container.querySelector('section[data-column="todo"]')).not.toBeNull(),
      { timeout: 15_000 },
    );
  }

  const reviewColumn = () => container.querySelector('section[data-column="review"]');

  it("omits the Review column and its empty text when no ticket is in review", async () => {
    tickets = [ticket("T-1", "done")];
    await renderBoard();

    expect(reviewColumn()).toBeNull();
    expect(container.textContent).not.toContain("No diffs waiting.");
  });

  it("keeps Todo, In Progress and Done rendering when they are empty", async () => {
    tickets = [];
    await renderBoard();

    expect(container.querySelector('section[data-column="todo"]')).not.toBeNull();
    expect(container.querySelector('section[data-column="in_progress"]')).not.toBeNull();
    expect(container.querySelector('section[data-column="done"]')).not.toBeNull();
    expect(reviewColumn()).toBeNull();
  });

  it("shows the Review column with its ticket, and hides it again when the ticket leaves", async () => {
    tickets = [ticket("T-2", "review")];
    await renderBoard();

    await vi.waitFor(() => expect(reviewColumn()).not.toBeNull());
    expect(reviewColumn()?.textContent).toContain("Ticket T-2");

    tickets = [ticket("T-2", "done")];
    act(() => boardTick());
    await vi.waitFor(() => expect(reviewColumn()).toBeNull(), { timeout: 8_000, interval: 50 });
    expect(container.textContent).not.toContain("No diffs waiting.");
  });

  it("reappears as soon as a ticket enters review", async () => {
    tickets = [ticket("T-3", "done")];
    await renderBoard();
    expect(reviewColumn()).toBeNull();

    tickets = [ticket("T-3", "review")];
    act(() => boardTick());
    await vi.waitFor(() => expect(reviewColumn()).not.toBeNull(), { timeout: 8_000, interval: 50 });
    await vi.waitFor(() => expect(reviewColumn()?.textContent).toContain("Ticket T-3"), {
      timeout: 8_000,
      interval: 50,
    });
  });

  it("hides Review under a repo filter whose repo has no review tickets, though another repo has one", async () => {
    addedRepos = [{ name: "other", root: "/repos/other" }];
    tickets = [ticket("T-4", "review", "other"), ticket("T-5", "done")];
    window.localStorage.setItem(REPO_FILTER_KEY, "zelio");
    await renderBoard();

    expect(reviewColumn()).toBeNull();
    expect(container.textContent).not.toContain("Ticket T-4");

    act(() => root.unmount());
    root = createRoot(container);
    window.localStorage.setItem(REPO_FILTER_KEY, "other");
    await renderBoard();
    expect(reviewColumn()?.textContent).toContain("Ticket T-4");
  });
});
