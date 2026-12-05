// @vitest-environment happy-dom
import { act, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/web/App.js";
import { Toaster } from "../src/web/components/ui/toast.js";
import { createApp } from "../src/server/app.js";
import { ZelioDb } from "../src/db/db.js";
import { createTunnelClient, type TunnelSocket } from "../src/cloud/tunnel.js";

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

/**
 * Auto closes its dialog before the board has answered, so a refusal has to
 * reach the person some other way. These go through App, the way a person
 * does: press `n`, type, click Auto.
 */
describe("Auto through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let created: Array<{ title: string; quick?: boolean }>;
  let confirmed: string[];
  let refuse: "create" | "confirm" | null;
  let holdCreate: Promise<void> | null;
  let planner: Promise<Response>;
  let alerts: string[];
  let browserAlerts: Array<{ title: string; options: NotificationOptions }>;
  let phoneAvailable: boolean;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    window.sessionStorage.removeItem("zelio.notifications");
    created = [];
    confirmed = [];
    refuse = null;
    holdCreate = null;
    alerts = [];
    browserAlerts = [];
    phoneAvailable = true;
    const notification = Object.assign(
      function Notification(title: string, options: NotificationOptions) {
        browserAlerts.push({ title, options });
        return { addEventListener: () => undefined, close: () => undefined };
      },
      { permission: "granted" },
    );
    vi.stubGlobal("Notification", notification);
    Object.defineProperty(window, "Notification", { configurable: true, value: notification });
    planner = Promise.resolve(
      json({
        conversation: {
          id: "s1",
          plan: {
            reply: "Choose",
            cards: [],
            questions: [
              {
                id: "q",
                text: "Which option?",
                derived: false,
                options: [{ id: "a", label: "A" }],
              },
            ],
          },
        },
      }),
    );
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        if (path === "/api/tickets" && init?.method === "POST") {
          await holdCreate;
          if (refuse === "create") return json({ error: "disk full" }, 500);
          const body = JSON.parse(String(init.body)) as { title: string; quick?: boolean };
          created.push(body);
          return json(
            {
              ticket: {
                ...body,
                id: "T-auto",
                goal: "",
                out_of_scope: "",
                acceptance: "",
                likely_files: [],
                context: [],
                verify: [],
                attachments: [],
                state: "proposed",
                profile: null,
                blocker_kind: null,
                blocker_reason: null,
                blocker_unblock: null,
                prepare_error: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                confirmed_at: null,
              },
            },
            201,
          );
        }
        if (path === "/api/tickets/T-auto/confirm") {
          if (refuse === "confirm") return json({ error: "the board is full" }, 409);
          confirmed.push(path);
          return json({ ticket: { id: "T-auto", state: "todo" } });
        }
        switch (path) {
          case "/api/orchestrator/intent":
            return planner;
          case "/api/orchestrator/messages":
            return new Promise<Response>(() => undefined);
          case "/api/orchestrator/planner-question":
            alerts.push(JSON.parse(String(init?.body)).conversationId);
            return phoneAvailable
              ? json({ status: "accepted" })
              : json({ error: "Phone push unavailable" }, 503);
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
            return json({
              settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true },
            });
          case "/api/repo":
            return json({ name: "zelio", indexing: false, index: null });
          case "/api/repos":
            return json({ home: { name: "zelio", root: "/repo" }, repos: [] });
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
                effectiveHarness: "pi",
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

  const openAndClickAuto = async (text: string, plan = false) => {
    await act(async () => {
      root.render(createElement(Fragment, null, createElement(App), createElement(Toaster)));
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
      setter?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      if (plan)
        field.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
      else document.querySelector<HTMLButtonElement>('button[aria-label="Skip planning"]')!.click();
    });
  };

  it.each([true, false])(
    "alerts through App when planner asks an option (phone available: %s)",
    async (available) => {
      phoneAvailable = available;
      const db = new ZelioDb(":memory:");
      const session = db.newTaskConversation();
      const conversation = db.setPlan(
        {
          reply: "Choose",
          cards: [],
          questions: [
            {
              id: "q",
              text: "Which option?",
              derived: false,
              options: [{ id: "a", label: "A", cost: "", recommended: true }],
            },
          ],
        },
        session.id,
      );
      let receive = (_data: string) => {};
      let open = () => {};
      const socket: TunnelSocket = {
        send(data) {
          const frame = JSON.parse(data);
          if (frame.t === "nudge")
            receive(
              JSON.stringify({
                t: "nudge-result",
                id: frame.id,
                accepted: available ? 1 : 0,
                failed: 0,
              }),
            );
        },
        close() {},
        onOpen(listener) {
          open = listener;
        },
        onMessage(listener) {
          receive = listener;
        },
        onClose() {},
        onError() {},
      };
      const client = createTunnelClient({
        url: "ws://test",
        boardId: "b",
        secret: "secret",
        build: "test",
        port: 7400,
        app: { fetch: () => new Response() },
        dial: () => socket,
      });
      const server = createApp({
        db,
        token: "test-token",
        port: 7400,
        phone: { pair: () => null, plannerQuestion: (id) => client.plannerQuestion(id) },
      });
      const fallbackFetch = globalThis.fetch;
      const deliveryStatuses: number[] = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        if (path === "/api/orchestrator/intent") return json({ conversation });
        if (path === "/api/orchestrator/planner-question") {
          alerts.push(JSON.parse(String(init?.body)).conversationId);
          const response = await server.request(`http://127.0.0.1:7400${path}`, {
            ...init,
            headers: {
              host: "127.0.0.1:7400",
              origin: "http://127.0.0.1:7400",
              "x-zelio-token": "test-token",
              "content-type": "application/json",
            },
          });
          deliveryStatuses.push(response.status);
          return response;
        }
        return fallbackFetch(input, init);
      });
      client.start();
      open();
      try {
        await openAndClickAuto("Ship the widget", true);
        await vi.waitFor(() => expect(alerts).toEqual([session.id]), { timeout: 15_000 });
        await vi.waitFor(() => expect(deliveryStatuses).toEqual([available ? 200 : 503]), {
          timeout: 15_000,
        });
        expect(document.querySelector('[aria-label="Notifications, 1 unread"]')).not.toBeNull();
        expect(document.body.textContent).toContain("Which option?");
        expect(browserAlerts).toContainEqual({
          title: "Zelio · Which option?",
          options: expect.objectContaining({ body: "Choose an option in the new-task dialog" }),
        });
        if (!available)
          await vi.waitFor(
            () => expect(document.body.textContent).toContain("Phone alert unavailable"),
            { timeout: 15_000 },
          );
        expect(created).toEqual([]);
      } finally {
        client.stop();
        db.close();
      }
    },
  );

  it("finishes in auto from an answer turn through App", async () => {
    await openAndClickAuto("Ship the widget", true);
    await vi.waitFor(() => expect(document.body.textContent).toContain("Which option?"), {
      timeout: 15_000,
    });
    act(() =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Not sure")!
        .click(),
    );
    await vi.waitFor(
      () => expect(document.querySelector('button[aria-label="Finish in auto"]')).not.toBeNull(),
      { timeout: 15_000 },
    );
    act(() =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Finish in auto"]')!.click(),
    );

    expect(document.querySelector('[role="dialog"][aria-label="New task"]')).toBeNull();
    await vi.waitFor(() => expect(confirmed).toHaveLength(1), { timeout: 15_000 });
    expect(created).toEqual([expect.objectContaining({ title: "Ship the widget", quick: true })]);
  });

  it.each(["Finish in auto", "Stop, then Discard"])(
    "leaves a pending planner through App with %s",
    async (choice) => {
      let release!: (response: Response) => void;
      planner = new Promise((resolve) => {
        release = resolve;
      });
      await openAndClickAuto("Ship the widget", true);
      const dialogButton = (text: string) =>
        [
          ...document.querySelectorAll<HTMLButtonElement>(
            '[role="dialog"][aria-label="New task"] button',
          ),
        ].find((button) => button.textContent === text)!;
      if (choice === "Finish in auto")
        act(() =>
          document.querySelector<HTMLButtonElement>('button[aria-label="Finish in auto"]')!.click(),
        );
      else {
        act(() => dialogButton("Stop").click());
        act(() => dialogButton("Discard").click());
      }
      expect(document.querySelector('[role="dialog"][aria-label="New task"]')).toBeNull();
      await act(async () =>
        release(
          json({
            conversation: {
              id: "late",
              plan: {
                reply: "Choose",
                cards: [],
                questions: [
                  { id: "q", text: "Which?", derived: false, options: [{ id: "a", label: "A" }] },
                ],
              },
            },
          }),
        ),
      );
      if (choice === "Finish in auto")
        await vi.waitFor(() => expect(confirmed).toHaveLength(1), { timeout: 15_000 });
      expect(created).toHaveLength(choice === "Finish in auto" ? 1 : 0);
      expect(alerts).toEqual([]);
    },
  );

  it("closes the dialog on the click while the board is still creating the ticket", async () => {
    let release!: () => void;
    holdCreate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openAndClickAuto("Ship the widget");

    expect(document.querySelector("textarea")).toBeNull();
    expect(created).toEqual([]);

    release();
    await vi.waitFor(() => expect(confirmed).toEqual(["/api/tickets/T-auto/confirm"]), {
      timeout: 15_000,
    });
    expect(created).toEqual([expect.objectContaining({ title: "Ship the widget", quick: true })]);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("says so in the banner when the board refuses the ticket", async () => {
    refuse = "create";
    await openAndClickAuto("Ship the widget");

    expect(document.querySelector("textarea")).toBeNull();
    await vi.waitFor(
      () => {
        const alert = document.querySelector('[role="alert"]');
        expect(alert?.textContent).toContain('Auto could not create "Ship the widget"');
      },
      { timeout: 15_000 },
    );
    expect(confirmed).toEqual([]);
  });

  it("names a ticket that was created but could not be started", async () => {
    refuse = "confirm";
    await openAndClickAuto("Ship the widget");

    await vi.waitFor(
      () => {
        const alert = document.querySelector('[role="alert"]');
        expect(alert?.textContent).toContain('"Ship the widget" was created but could not');
      },
      { timeout: 15_000 },
    );
  });
});
