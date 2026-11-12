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

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    created = [];
    confirmed = [];
    refuse = null;
    holdCreate = null;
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

  const openAndClickAuto = async (text: string) => {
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
      setter?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const auto = [...document.querySelectorAll("button")].find((b) => b.textContent === "Auto")!;
    act(() => auto.click());
  };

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
