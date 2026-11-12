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
  acceptance: "Reading it still works; moving it does not.",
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
  branch: "chore/still-merged",
  archived_at: null,
};

const archivedComment: Comment = {
  id: "comment-1",
  ticket_id: archived.id,
  type: "comment",
  text: "Archived after merge.",
  author: "user",
  blocker_kind: null,
  created_at: "2026-11-08T09:00:00.000Z",
};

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

function apiResponse(input: RequestInfo | URL): Response {
  const { pathname } = new URL(String(input), window.location.href);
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
      return json({ settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true } });
    case "/api/repo":
      return json({ name: "zelio", indexing: false, index: null });
    case `/api/tickets/${archived.id}`:
      return json({ ticket: archived, comments: [archivedComment], run: null });
    case `/api/tickets/${archived.id}/diff`:
      return json({ files: [], added: 0, removed: 0 });
    default:
      throw new Error(`Unexpected API request: ${pathname}`);
  }
}

/** One keystroke, the way React's controlled input sees it. */
function type(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** ⌘K from anywhere, which is how a person reaches the palette. */
async function openPalette(): Promise<HTMLInputElement> {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
  });
  return vi.waitFor(
    () => {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Search tickets"]');
      if (!input) throw new Error("the palette has not opened");
      return input;
    },
    { timeout: 15_000 },
  );
}

describe("archived tickets on the board route", () => {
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
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = new URL(String(input), window.location.href);
        requests.push(`${init?.method ?? "GET"} ${pathname}`);
        return Promise.resolve(apiResponse(input));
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

  it("leaves the archived ticket out of every column while ⌘K still finds it by title and id", async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => expect(container.querySelector('[aria-label="Open T-901 timeline"]')).not.toBeNull(),
      { timeout: 15_000 },
    );

    // Failure case: with the palette closed the archived ticket is in no column.
    expect(container.querySelector('[aria-label="Open T-900 timeline"]')).toBeNull();
    expect(container.querySelectorAll('[data-column="done"] [aria-label^="Open "]')).toHaveLength(
      1,
    );

    const input = await openPalette();
    type(input, "Retired work");
    const row = await vi.waitFor(
      () => {
        const found = document.querySelector("#search-option-T-900");
        if (!found) throw new Error("the archived ticket is not in the palette");
        return found;
      },
      { timeout: 15_000 },
    );
    // Its own label, not the column its state maps to.
    expect(row.textContent).toContain("Archived");
    expect(row.textContent).not.toContain("Complete");

    type(input, "t-900");
    await vi.waitFor(() => expect(document.querySelector("#search-option-T-900")).not.toBeNull(), {
      timeout: 15_000,
    });
  });

  it("opens the same drawer read-only from a palette row", async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => expect(container.querySelector('[aria-label="Open T-901 timeline"]')).not.toBeNull(),
      { timeout: 15_000 },
    );

    const input = await openPalette();
    type(input, "T-900");
    const row = await vi.waitFor(
      () => {
        const found = document.querySelector("#search-option-T-900");
        if (!found) throw new Error("the archived ticket is not in the palette");
        return found;
      },
      { timeout: 15_000 },
    );

    act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const panel = await vi.waitFor(
      () => {
        const found = document.querySelector('[data-ticket-panel="T-900"]');
        if (!found) throw new Error("the drawer did not open on the archived ticket");
        return found as HTMLElement;
      },
      { timeout: 15_000 },
    );

    expect(panel.textContent).toContain("Retired work");
    expect(panel.textContent).toContain("Keep the record after Complete archived it.");
    expect(panel.querySelector('[data-ticket-branch="chore/retired-work"]')).not.toBeNull();

    // Nothing in the drawer can move it, and no move was asked of the server.
    expect(
      [...panel.querySelectorAll("[data-move-to]")].filter((el) => !el.hasAttribute("disabled")),
    ).toEqual([]);
    expect(requests.filter((entry) => entry.includes("/transition"))).toEqual([]);

    act(() => {
      panel.querySelector<HTMLButtonElement>('button[aria-label="Comments"]')?.click();
    });
    await vi.waitFor(() => expect(panel.textContent).toContain("Archived after merge."), {
      timeout: 15_000,
    });

    act(() => {
      panel.querySelector<HTMLButtonElement>('button[aria-label="Spec"]')?.click();
    });
    await vi.waitFor(
      () => expect(panel.textContent).toContain("Reading it still works; moving it does not."),
      { timeout: 15_000 },
    );

    // The read-only switch reached the panel: its one destructive write is off.
    act(() => {
      const actions = panel.querySelector<HTMLButtonElement>('button[aria-label="Ticket actions"]');
      expect(actions).not.toBeNull();
      actions!.click();
    });
    act(() => {
      panel.querySelector<HTMLButtonElement>("[data-delete-ticket]")?.click();
    });
    const confirm = await vi.waitFor(
      () => {
        const button = panel.querySelector<HTMLButtonElement>("[data-delete-confirm]");
        expect(button).not.toBeNull();
        expect(button?.disabled).toBe(true);
        return button!;
      },
      { timeout: 15_000 },
    );
    act(() => confirm.click());
    expect(requests.filter((entry) => entry.startsWith("DELETE "))).toEqual([]);
  });
});
