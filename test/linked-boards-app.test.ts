// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/web/App.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const profile = {
  name: "developer",
  harness: "",
  model: "",
  thinking: "low",
  touchesRepo: true,
  extraPrompt: "",
};

const spec = {
  out_of_scope: "Notification grouping.",
  acceptance: "Tapping a nudge for T-1 opens T-1.",
  rationale: "",
  assumed: [],
  decided: [],
};
const localCard = {
  ...spec,
  id: "c1",
  title: "Open the ticket from a push notification",
  goal: "Tapping a push opens that ticket.",
  likely_files: ["src/web/public/sw.js"],
};
const cloudCard = {
  ...spec,
  id: "c2",
  title: "Forward ticketId in the push relay",
  goal: "The relay's payload carries ticketId.",
  likely_files: ["apps/api/src/relay.ts"],
  board: "zelio-cloud",
};

const ticket = (body: Record<string, unknown>) => ({
  goal: "",
  out_of_scope: "",
  acceptance: "",
  likely_files: [],
  context: [],
  verify: [],
  attachments: [],
  profile: null,
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  prepare_error: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  confirmed_at: null,
  ...body,
  id: "T-1",
  state: "proposed",
});

/**
 * The new-task dialog through App, the way a person reaches it: press `n`,
 * describe, Enter, look at the drafts, Confirm. Only `/api/*` is stubbed.
 */
describe("a card for another board, through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let writes: Array<{ path: string; body: Record<string, unknown> }>;
  let running: boolean;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    writes = [];
    running = true;
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        if (init?.method === "POST") {
          const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
          writes.push({ path, body });
          if (path === "/api/orchestrator/intent") {
            return json({
              conversation: {
                id: "s1",
                kind: "task",
                messages: [],
                plan: {
                  reply: "One card per repository.",
                  questions: [],
                  cards: [localCard, cloudCard],
                  boards: ["zelio-cloud"],
                },
              },
            });
          }
          if (path === "/api/boards/zelio-cloud/tickets") {
            return json({ ticket: { id: "C-9", state: "queued" }, board: "zelio-cloud" }, 201);
          }
          if (path === "/api/tickets") return json({ ticket: ticket(body) }, 201);
          if (path === "/api/tickets/T-1/confirm") {
            return json({ ticket: { ...ticket({}), state: "queued" } });
          }
          if (path === "/api/orchestrator/confirmed") {
            return json({ conversation: { id: "s1", messages: [], plan: null } });
          }
          return json({});
        }
        switch (path) {
          case "/api/boards":
            return json({
              boards: [
                {
                  name: "zelio-cloud",
                  root: "/repos/zelio-cloud",
                  description: "Cloud API",
                  running,
                },
              ],
            });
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
            return json({ profiles: [profile] });
          case "/api/orchestrator":
            return json({ conversation: { messages: [], plan: null } });
          case "/api/workflows":
            return json({ workflows: {} });
          case "/api/settings":
            return json({ settings: { maxAgents: 2, plannerThinking: "high" } });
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
                plannerModel: "x",
                developerModel: "x",
                effectiveHarness: "pi",
                effectiveDeveloperModel: "x",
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

  const reachDrafts = async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("To Do"), { timeout: 15_000 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    const field = await vi.waitFor(
      () => {
        const found = document.querySelector("textarea");
        expect(found).toBeTruthy();
        return found!;
      },
      { timeout: 15_000 },
    );
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(field, "tapping a push notification opens that ticket");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    return vi.waitFor(
      () => {
        const chips = [...document.querySelectorAll('[data-testid="card-board"]')];
        expect(chips.map((chip) => chip.textContent)).toEqual(["this board", "zelio-cloud board"]);
        const confirm = [...document.querySelectorAll("button")].find(
          (button) => button.textContent === "Confirm",
        );
        expect(confirm).toBeTruthy();
        return confirm!;
      },
      { timeout: 15_000 },
    );
  };

  it("shows where each card runs and files the other repository's card on its board", async () => {
    const confirm = await reachDrafts();
    await act(async () => confirm.click());

    await vi.waitFor(
      () =>
        expect(writes.map((write) => write.path)).toEqual([
          "/api/orchestrator/intent",
          "/api/boards/zelio-cloud/tickets",
          "/api/tickets",
          "/api/tickets/T-1/confirm",
          "/api/orchestrator/confirmed",
        ]),
      { timeout: 15_000 },
    );
    const filed = writes.find((write) => write.path === "/api/boards/zelio-cloud/tickets")!;
    expect(filed.body).toMatchObject({ title: cloudCard.title, conversationId: "s1" });
    expect(filed.body).not.toHaveProperty("board");
    const local = writes.find((write) => write.path === "/api/tickets")!;
    expect(local.body.title).toBe(localCard.title);
    expect(
      writes.find((write) => write.path === "/api/orchestrator/confirmed")!.body,
    ).toMatchObject({ created: 2 });
  });

  it("creates nothing anywhere when the other board is not running", async () => {
    running = false;
    const confirm = await reachDrafts();
    await act(async () => confirm.click());

    await vi.waitFor(
      () =>
        expect(container.ownerDocument.body.textContent).toContain(
          "The zelio-cloud board is not running. Start zelio in /repos/zelio-cloud",
        ),
      { timeout: 15_000 },
    );
    expect(writes.map((write) => write.path)).toEqual(["/api/orchestrator/intent"]);
  });
});
