// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import type { Comment, Snapshot, Ticket } from "../src/web/lib/api.js";

const archived: Ticket = {
  id: "T-900",
  title: "Retired work",
  goal: "Keep the record after Complete archived it.",
  out_of_scope: "Restoring it.",
  acceptance: "Reading it still works.",
  likely_files: ["src/db/db.ts"],
  attachments: [],
  state: "done",
  profile: "developer",
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  branch: "chore/retired-work",
  archived_at: "2026-11-08T09:00:00.000Z",
  created_at: "2026-11-07T00:00:00.000Z",
  updated_at: "2026-11-08T09:00:00.000Z",
  confirmed_at: "2026-11-07T00:00:00.000Z",
};

const live: Ticket = {
  ...archived,
  id: "T-901",
  title: "Still merged work",
  state: "in_progress",
  branch: "chore/still-merged",
  archived_at: null,
};

const comment = (ticket: Ticket, text: string): Comment => ({
  id: `comment-${ticket.id}`,
  ticket_id: ticket.id,
  type: "comment",
  text,
  author: "user",
  blocker_kind: null,
  created_at: "2026-11-08T09:00:00.000Z",
});

const snapshot: Snapshot = {
  rev: 7,
  tickets: [live],
  archived: [archived],
  runs: {},
  costs: {},
  turnStatus: null,
  runStatuses: [],
  serverTime: "2026-11-08T09:00:00.000Z",
};
let testsFirstEnabled = true;

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** Only `/api/*` is stubbed; anything the board does not ask for answers `{}`. */
function apiResponse(pathname: string): Response {
  switch (pathname) {
    case "/api/me":
      return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
    case "/api/snapshot":
      return json(snapshot, { etag: '"board-7"' });
    case "/api/profiles":
      return json({ profiles: [] });
    case "/api/orchestrator":
      return json({ conversation: { messages: [], plan: null } });
    case "/api/workflows":
      return json({ workflows: {} });
    case "/api/settings":
      return json({ settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled } });
    case "/api/repo":
      return json({ name: "zelio", indexing: false, index: null });
    case `/api/tickets/${live.id}`:
      return json({ ticket: live, comments: [comment(live, "Still merged.")], run: null });
    case `/api/tickets/${archived.id}`:
      return json({ ticket: archived, comments: [comment(archived, "Archived.")], run: null });
    case `/api/tickets/${live.id}/diff`:
    case `/api/tickets/${archived.id}/diff`:
      return json({ files: [], added: 0, removed: 0 });
    default:
      return json({});
  }
}

const panelFor = (id: string) => document.querySelector(`[data-ticket-panel="${id}"]`);

/** Moves the hash the way a pasted link or a tap does, and tells listeners. */
function navigateHash(hash: string): void {
  window.location.hash = hash;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

describe("the board's #/ticket/<id> route, through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let requests: string[];

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    requests = [];
    testsFirstEnabled = true;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = new URL(String(input), window.location.href);
        requests.push(`${init?.method ?? "GET"} ${pathname}`);
        if (pathname === "/api/settings" && init?.method === "PUT") {
          testsFirstEnabled = (JSON.parse(String(init.body)) as { testsFirstEnabled: boolean })
            .testsFirstEnabled;
          return Promise.resolve(
            json({ settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled } }),
          );
        }
        return Promise.resolve(apiResponse(pathname));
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
    window.location.hash = "";
    vi.unstubAllGlobals();
  });

  it("opens the ticket's panel with its comments loaded when the board loads on that id", async () => {
    window.location.hash = `#/ticket/${live.id}`;
    await act(async () => {
      root.render(createElement(App));
    });

    const panel = await vi.waitFor(
      () => {
        const found = panelFor(live.id);
        if (!found) throw new Error("the panel for the routed ticket is not open");
        return found as HTMLElement;
      },
      { timeout: 15_000 },
    );
    expect(panel.textContent).toContain("Still merged work");
    await vi.waitFor(() => expect(panel.textContent).toContain("Still merged."), {
      timeout: 15_000,
    });
    expect(requests).toContain(`GET /api/tickets/${live.id}`);
  });

  it("switches the panel when the hash moves to another ticket", async () => {
    window.location.hash = `#/ticket/${live.id}`;
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(panelFor(live.id)).not.toBeNull(), { timeout: 15_000 });

    act(() => navigateHash(`#/ticket/${archived.id}`));

    await vi.waitFor(
      () => {
        expect(panelFor(archived.id)).not.toBeNull();
        expect(panelFor(live.id)).toBeNull();
      },
      { timeout: 15_000 },
    );
    expect(requests).toContain(`GET /api/tickets/${archived.id}`);
  });

  it("shows the board with no panel for an id the board does not know, and keeps #/board and #/settings", async () => {
    window.location.hash = "#/ticket/T-404";
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () =>
        expect(container.querySelector(`[aria-label="Open ${live.id} timeline"]`)).not.toBeNull(),
      { timeout: 15_000 },
    );
    expect(document.querySelector("[data-ticket-panel]")).toBeNull();
    expect(requests.some((request) => request.includes("/api/tickets/T-404"))).toBe(false);

    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')?.click());
    await vi.waitFor(() => expect(container.textContent).toContain("Board settings"), {
      timeout: 15_000,
    });
    expect(document.querySelector("[data-ticket-panel]")).toBeNull();

    act(() => navigateHash("#/board"));
    await vi.waitFor(
      () =>
        expect(container.querySelector(`[aria-label="Open ${live.id} timeline"]`)).not.toBeNull(),
      { timeout: 15_000 },
    );
    expect(document.querySelector("[data-ticket-panel]")).toBeNull();
  });

  it("reaches Settings through the board route and saves the tests-first toggle", async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () =>
        expect(container.querySelector(`[aria-label="Open ${live.id} timeline"]`)).not.toBeNull(),
      { timeout: 15_000 },
    );
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')?.click());
    const toggle = await vi.waitFor(
      () => {
        const found = container.querySelector<HTMLButtonElement>(
          'button[role="switch"][aria-label="Tests first"]',
        );
        if (!found) throw new Error("Tests first toggle is not rendered");
        return found;
      },
      { timeout: 15_000 },
    );
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      toggle.click();
    });
    await vi.waitFor(() => expect(testsFirstEnabled).toBe(false));
    expect(requests).toContain("PUT /api/settings");
  });
});
