// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RunStatus } from "../src/run/types.js";
import { App } from "../src/web/App.js";
import type { Snapshot, Ticket } from "../src/web/lib/api.js";

const ticket: Ticket = {
  id: "T-950",
  title: "Changed some files",
  goal: "Show the diff without flicker.",
  out_of_scope: "Anything else.",
  acceptance: "The diff stays on screen.",
  likely_files: ["src/web/App.tsx"],
  attachments: [],
  state: "review",
  profile: "developer",
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  branch: "fix/diff-flicker",
  archived_at: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  confirmed_at: "2026-12-01T00:00:00.000Z",
};

let run: RunStatus;
let rev: number;

const snapshot = (): Snapshot => ({
  rev,
  tickets: [ticket],
  archived: [],
  runs: {},
  costs: {},
  turnStatus: null,
  runStatuses: [run],
  serverTime: "2026-12-01T00:00:00.000Z",
});

/** Records the tick listeners so the test can refresh the board the way the server does. */
const tickListeners: Array<() => void> = [];
class TickSource {
  addEventListener(type: string, listener: () => void): void {
    if (type === "tick") tickListeners.push(listener);
  }
  close(): void {}
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** Only `/api/*` is stubbed; every snapshot read builds fresh objects, as JSON does. */
function apiResponse(pathname: string): Response {
  switch (pathname) {
    case "/api/me":
      return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
    case "/api/snapshot":
      return json(snapshot());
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
    case `/api/tickets/${ticket.id}`:
      return json({ ticket, comments: [], run: null });
    case `/api/tickets/${ticket.id}/diff`:
      return json({
        files: [{ path: "src/a.ts", additions: 3, deletions: 1, patch: "" }],
        additions: 3,
        deletions: 1,
      });
    default:
      return json({});
  }
}

/** One server tick: the board rereads the snapshot and gets fresh objects. */
async function tick(): Promise<void> {
  rev += 1;
  await act(async () => {
    for (const listener of tickListeners) listener();
  });
}

describe("the ticket's diff across board refreshes, through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let diffReads: number;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = `#/ticket/${ticket.id}`;
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", TickSource);
    tickListeners.length = 0;
    diffReads = 0;
    rev = 1;
    run = {
      ticketId: ticket.id,
      runId: "run-1",
      label: "developer",
      tool: null,
      startedAt: 1,
      endedAt: 2,
      phase: "done",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const { pathname } = new URL(String(input), window.location.href);
        if (pathname === `/api/tickets/${ticket.id}/diff`) diffReads += 1;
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

  it("keeps the loaded diff through refreshes and reloads it only when a new run finishes", async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain("+3"), { timeout: 15_000 });
    expect(diffReads).toBe(1);
    await vi.waitFor(() => expect(tickListeners.length).toBeGreaterThan(0), { timeout: 15_000 });

    // Same finished run, delivered as a fresh object by each refresh.
    for (let i = 0; i < 3; i += 1) {
      await tick();
      expect(document.body.textContent).not.toContain("Loading diff…");
    }
    expect(diffReads).toBe(1);

    run = { ...run, runId: "run-2", startedAt: 3, endedAt: 4 };
    await tick();
    await vi.waitFor(() => expect(diffReads).toBe(2), { timeout: 15_000 });
    expect(document.body.textContent).not.toContain("Loading diff…");
  });
});
