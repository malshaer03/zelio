// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/web/App.js";
import { boardReducer, cardsForColumn, EMPTY_BOARD } from "../src/web/lib/move-motion.js";
import type { Ticket } from "../src/web/lib/api.js";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

describe("empty In Progress column", () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.href).pathname;
        const data: Record<string, unknown> = {
          "/api/me": { principal: { kind: "local" }, capabilities: [], build: "test" },
          "/api/snapshot": {
            rev: 1,
            tickets: [],
            archived: [],
            runs: {},
            costs: {},
            turnStatus: null,
            runStatuses: [],
            serverTime: "2026-11-15T09:00:00Z",
          },
          "/api/profiles": { profiles: [] },
          "/api/orchestrator": { conversation: { messages: [], plan: null } },
          "/api/workflows": { workflows: {} },
          "/api/settings": { settings: {} },
          "/api/repo": { name: "test", indexing: false, index: null },
          "/api/agent-models": { harness: "pi", models: [], error: null },
        };
        return Promise.resolve(json(data[path] ?? {}));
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
  it("keeps an arriving card and its column through the move animation, then removes the empty column", () => {
    const ticket: Ticket = {
      id: "ticket-1",
      title: "Ticket",
      goal: "",
      out_of_scope: "",
      acceptance: "",
      likely_files: [],
      attachments: [],
      state: "todo",
      profile: null,
      blocker_kind: null,
      blocker_reason: null,
      blocker_unblock: null,
      created_at: "2026-11-15T09:00:00Z",
      updated_at: "2026-11-15T09:00:00Z",
      confirmed_at: null,
    };
    let state = boardReducer(EMPTY_BOARD, { type: "loaded", tickets: [ticket] });
    state = boardReducer(state, { type: "upsert", ticket: { ...ticket, state: "in_progress" } });
    const motion = state.moves[0]!;
    expect(motion.phase).toBe("out");
    expect(cardsForColumn("in_progress", state.tickets, state.moves)).toHaveLength(0);
    expect(
      state.moves.filter((move) => move.phase === "out" && move.to === "in_progress"),
    ).toHaveLength(1);
    state = boardReducer(state, { type: "out-finished", id: motion.id });
    expect(cardsForColumn("in_progress", state.tickets, state.moves)).toMatchObject([
      { ticket: { state: "in_progress" }, motion: { phase: "in" } },
    ]);
    state = boardReducer(state, { type: "in-finished", id: motion.id });
    expect(cardsForColumn("in_progress", state.tickets, state.moves)).toHaveLength(1);
    state = boardReducer(state, { type: "upsert", ticket: { ...ticket, state: "done" } });
    expect(state.moves.some((move) => move.to === "done")).toBe(true);
    state = boardReducer(state, { type: "out-finished", id: state.moves[0]!.id });
    expect(cardsForColumn("in_progress", state.tickets, state.moves)).toHaveLength(0);
  });

  it("hides empty In Progress while retaining the other board columns", async () => {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.querySelector('[data-column="todo"]')).not.toBeNull(), {
      timeout: 15000,
    });
    expect(container.querySelector('[data-column="in_progress"]')).toBeNull();
    expect(container.querySelector('[data-column="done"]')).not.toBeNull();
  });
});
