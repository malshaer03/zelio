// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { profileFor } from "../src/run/profiles.js";
import type { StageWorkflow } from "../src/run/workflow.js";
import { App } from "../src/web/App.js";
import { Column } from "../src/web/components/column.js";
import { COLUMNS } from "../src/web/components/columns.js";
import type { Snapshot } from "../src/web/lib/api.js";

const workflow = (): StageWorkflow => ({ checks: [], notes: "", askFirst: [] });
const click = (element: Element) =>
  act(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
describe("editing agents from In Progress's column menu", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });
  it("opens Edit agents only from In Progress", () => {
    const onEditAgent = vi.fn();
    const column = COLUMNS.find((item) => item.id === "in_progress")!;
    act(() =>
      root.render(
        createElement(Column, {
          column,
          cards: [],
          runStatuses: {},
          comments: {},
          onSelect: () => undefined,
          onNewTask: () => undefined,
          onMove: () => undefined,
          workflow: workflow(),
          onEditWorkflow: () => undefined,
          onEditAgent,
        }),
      ),
    );
    click(document.querySelector('button[aria-label="In Progress options"]')!);
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent?.trim() === "Edit agents",
    )!;
    click(item);
    expect(onEditAgent).toHaveBeenCalledOnce();
  });
});

const snapshot: Snapshot = {
  rev: 3,
  tickets: [
    {
      id: "ticket-1",
      title: "Running ticket",
      goal: "",
      out_of_scope: "",
      acceptance: "",
      likely_files: [],
      state: "in_progress",
      repo: "zelio",
      attachments: [],
      profile: null,
      blocker_kind: null,
      blocker_reason: null,
      blocker_unblock: null,
      created_at: "2026-11-15T09:00:00Z",
      updated_at: "2026-11-15T09:00:00Z",
      confirmed_at: null,
    },
  ],
  archived: [],
  runs: {},
  costs: {},
  turnStatus: null,
  runStatuses: [],
  serverTime: "2026-11-15T09:00:00.000Z",
};

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** The board's saved settings, as the server keeps them between reloads. */
let plannerChoiceEnabled = false;
let failSettingsSave = false;
const settingsBody = () => ({
  maxAgents: 2,
  plannerThinking: "high",
  testsFirstEnabled: false,
  plannerChoiceEnabled,
});

/** Only `/api/*` is stubbed; anything the board does not ask for answers `{}`. */
function apiResponse(pathname: string): Response {
  switch (pathname) {
    case "/api/me":
      return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
    case "/api/snapshot":
      return json(snapshot, 200);
    case "/api/profiles":
      return json({ profiles: [profileFor("developer"), profileFor("reviewer")] });
    case "/api/orchestrator":
      return json({ conversation: { messages: [], plan: null } });
    case "/api/workflows":
      return json({ workflows: {} });
    case "/api/settings":
      return json({ settings: settingsBody() });
    case "/api/repo":
      return json({ name: "zelio", indexing: false, index: null });
    case "/api/agent-models":
      return json({ harness: "pi", models: [], error: null });
    default:
      return json({});
  }
}

describe("the planner-choice switch in Edit agents, through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let requests: string[];

  const renderBoard = async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => {
        if (!container.querySelector('button[aria-label="In Progress options"]'))
          throw new Error("the board is not rendered");
      },
      { timeout: 15_000 },
    );
  };

  const openEditAgents = async () => {
    click(container.querySelector('button[aria-label="In Progress options"]')!);
    const item = await vi.waitFor(
      () => {
        const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (entry) => entry.textContent?.trim() === "Edit agents",
        );
        if (!found) throw new Error("Edit agents is not in the In Progress menu");
        return found;
      },
      { timeout: 15_000 },
    );
    click(item);
  };

  const plannerSwitch = () =>
    document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Planner choice"]');

  /** The switch is disabled until the board's settings have loaded. */
  const loadedSwitch = () =>
    vi.waitFor(
      () => {
        const found = plannerSwitch();
        if (!found || found.disabled) throw new Error("the planner-choice switch is not ready");
        return found;
      },
      { timeout: 15_000 },
    );

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    plannerChoiceEnabled = false;
    failSettingsSave = false;
    requests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = new URL(String(input), window.location.href);
        const method = init?.method ?? "GET";
        requests.push(`${method} ${pathname}`);
        if (pathname === "/api/settings" && method === "PUT") {
          if (failSettingsSave) return Promise.resolve(json({ error: "disk is full" }, 500));
          const patch = JSON.parse(String(init?.body)) as { plannerChoiceEnabled?: boolean };
          plannerChoiceEnabled = patch.plannerChoiceEnabled ?? plannerChoiceEnabled;
          return Promise.resolve(json({ settings: settingsBody() }));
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

  it("saves the switch, keeps it after reopening the editor and reloading the board", async () => {
    await renderBoard();
    await openEditAgents();
    expect((await loadedSwitch()).getAttribute("aria-checked")).toBe("false");

    await act(async () => {
      (await loadedSwitch()).click();
    });
    await vi.waitFor(() => expect(plannerSwitch()?.getAttribute("aria-checked")).toBe("true"));
    expect(plannerChoiceEnabled).toBe(true);

    act(() =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Close agents editor"]')
        ?.click(),
    );
    await openEditAgents();
    expect((await loadedSwitch()).getAttribute("aria-checked")).toBe("true");

    act(() => root.unmount());
    root = createRoot(container);
    await renderBoard();
    await openEditAgents();
    expect((await loadedSwitch()).getAttribute("aria-checked")).toBe("true");
    expect(requests).toContain("PUT /api/settings");
  });

  it("shows the error and does not report the switch as saved when the save fails", async () => {
    failSettingsSave = true;
    await renderBoard();
    await openEditAgents();

    await act(async () => {
      (await loadedSwitch()).click();
    });
    const alert = await vi.waitFor(
      () => {
        const found = document.querySelector<HTMLElement>(
          '[data-agents-planner-choice] [role="alert"]',
        );
        if (!found) throw new Error("the save error is not shown");
        return found;
      },
      { timeout: 15_000 },
    );
    expect(alert.textContent).toBe("disk is full");
    expect(plannerSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(plannerChoiceEnabled).toBe(false);
  });
});
