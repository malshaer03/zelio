// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import type { Snapshot, Ticket } from "../src/web/lib/api.js";

function ticket(id: string, title: string, state: Ticket["state"]): Ticket {
  return {
    id,
    title,
    goal: "Keep every archived card.",
    out_of_scope: "",
    acceptance: "",
    likely_files: [],
    attachments: [],
    state,
    profile: null,
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    confirmed_at: null,
  };
}

const done = ticket("T-done", "Land the dark theme", "done");
const reviewing = ticket("T-review", "Still in review", "review");

class TickEventSource {
  static current: TickEventSource | null = null;
  private listeners = new Map<string, Set<() => void>>();

  constructor() {
    TickEventSource.current = this;
  }

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  close(): void {}

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("archiving Complete from its column menu", () => {
  let container: HTMLDivElement;
  let root: Root;
  let archiveCalls: number;

  beforeEach(() => {
    archiveCalls = 0;
    let tickets = [done, reviewing];
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", TickEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
        const { pathname } = new URL(String(input), window.location.href);
        if (pathname === "/api/tickets/archive-done") {
          archiveCalls += 1;
          const archived = tickets.filter((item) => item.state === "done").length;
          tickets = tickets.filter((item) => item.state !== "done");
          // The server answers, then its revision tick asks the board for the
          // snapshot that no longer carries the archived cards.
          if (archived > 0) queueMicrotask(() => TickEventSource.current?.emit("tick"));
          return Promise.resolve(json({ archived }));
        }
        const snapshot: Snapshot = {
          rev: archiveCalls + 1,
          tickets,
          runs: {},
          costs: {},
          turnStatus: null,
          runStatuses: [],
          serverTime: "2026-01-01T00:00:00.000Z",
        };
        switch (pathname) {
          case "/api/me":
            return Promise.resolve(json({ principal: { kind: "local" }, capabilities: [] }));
          case "/api/snapshot":
            return Promise.resolve(json(snapshot, { etag: '"board-1"' }));
          case "/api/profiles":
            return Promise.resolve(json({ profiles: [] }));
          case "/api/orchestrator":
            return Promise.resolve(json({ conversation: { messages: [], plan: null } }));
          case "/api/workflows":
            return Promise.resolve(json({ workflows: {} }));
          case "/api/settings":
            return Promise.resolve(
              json({
                settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true },
              }),
            );
          case "/api/repo":
            return Promise.resolve(json({ name: "zelio", indexing: false, index: null }));
          default:
            return Promise.reject(new Error(`Unexpected API request: ${init.method} ${pathname}`));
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
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  // A section: the phone list's cards carry data-column too, for their status edge.
  const column = (id: string) =>
    container.querySelector<HTMLElement>(`section[data-column="${id}"]`);

  const openMenu = async () => {
    if (!container.querySelector('[role="menu"]')) {
      const button = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Complete options"]',
      );
      if (!button) throw new Error("no Complete menu button");
      await act(async () => {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    }
    return [...container.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map(
      (item) => item.textContent?.trim(),
    );
  };

  const pressArchive = async () => {
    const item = [...container.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent?.trim() === "Archive completed",
    );
    if (!item) throw new Error("no Archive completed item");
    await act(async () => {
      item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  };

  it("offers Complete exactly Archive completed, and empties it in one press", async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(column("done")?.textContent).toContain(done.title), {
      timeout: 15_000,
    });

    expect(await openMenu()).toEqual(["Archive completed"]);
    expect(column("done")?.querySelector("header [data-column-count]")?.textContent).toBe("1");

    await pressArchive();

    await vi.waitFor(() => expect(column("done")?.textContent).toContain("Nothing merged yet."), {
      timeout: 15_000,
    });
    expect(column("done")?.textContent).not.toContain(done.title);
    expect(column("done")?.querySelector("header [data-column-count]")).toBeNull();
    expect(column("review")?.textContent).toContain(reviewing.title);
  });

  it("shows no error when Complete is already empty", async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(column("done")?.textContent).toContain(done.title), {
      timeout: 15_000,
    });

    expect(await openMenu()).toEqual(["Archive completed"]);
    await pressArchive();
    await vi.waitFor(() => expect(column("done")?.textContent).toContain("Nothing merged yet."), {
      timeout: 15_000,
    });

    expect(await openMenu()).toEqual(["Archive completed"]);
    await pressArchive();
    await vi.waitFor(() => expect(archiveCalls).toBe(2), { timeout: 15_000 });

    expect(column("done")?.textContent).toContain("Nothing merged yet.");
    expect(container.textContent).not.toContain("could not archive completed tickets");
    expect(container.textContent).not.toContain("process still running");
  });
});
