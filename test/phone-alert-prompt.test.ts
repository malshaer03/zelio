// @vitest-environment happy-dom
import { Fragment, act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import { Toaster } from "../src/web/components/ui/toast.js";
import type { Snapshot } from "../src/web/lib/api.js";

const SNAPSHOT = {
  rev: 1,
  tickets: [],
  runs: {},
  costs: {},
  turnStatus: null,
  runStatuses: [],
  serverTime: "2026-11-13T00:00:00.000Z",
} as unknown as Snapshot;

interface PhoneOptions {
  principal?: "tunnel" | "local";
  permission?: NotificationPermission;
  subscribed?: boolean;
  /** No service worker or PushManager: a browser without push. */
  noPushApi?: boolean;
  /** Status of GET /api/push/key; 503 is a board with no VAPID keys. */
  keyStatus?: number;
  /** Status of POST /api/push; anything but 204 is a failed save. */
  saveStatus?: number;
  /** What the browser answers when the permission prompt is shown. */
  browserAnswer?: NotificationPermission;
}

let requests: string[] = [];
let requestPermission: ReturnType<typeof vi.fn>;
let subscribe: ReturnType<typeof vi.fn>;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function installPhone(options: PhoneOptions = {}): void {
  const {
    principal = "tunnel",
    permission = "default",
    subscribed = false,
    noPushApi = false,
    keyStatus = 200,
    saveStatus = 204,
    browserAnswer = "granted",
  } = options;

  const subscription = {
    endpoint: "https://push.example.test/send/abc",
    expirationTime: null,
    getKey: (name: string) =>
      name === "p256dh" ? new Uint8Array([1, 2, 3]).buffer : new Uint8Array([4, 5]).buffer,
    unsubscribe: vi.fn(async () => true),
  };
  subscribe = vi.fn(async () => subscription);

  const notification = Object.assign(function Notification() {}, {
    permission,
    requestPermission: vi.fn(async () => {
      notification.permission = browserAnswer;
      return browserAnswer;
    }),
  });
  requestPermission = notification.requestPermission;
  vi.stubGlobal("Notification", notification);

  if (!noPushApi) {
    Object.defineProperty(window, "PushManager", { configurable: true, value: Object });
    const registration = {
      pushManager: {
        subscribe,
        getSubscription: vi.fn(async () => (subscribed ? subscription : null)),
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => registration),
        ready: Promise.resolve(registration),
      },
    });
  }

  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener(): void {}
      close(): void {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), "http://localhost/");
      const method = init?.method ?? "GET";
      requests.push(`${method} ${pathname}`);
      switch (pathname) {
        case "/api/me":
          return json({ principal: { kind: principal }, capabilities: [], build: "test" });
        case "/api/snapshot":
          return json(SNAPSHOT);
        case "/api/push/key":
          return keyStatus === 200
            ? json({ key: "AQID" })
            : json({ error: "alerts are not configured", code: "push_unavailable" }, keyStatus);
        case "/api/push":
          return saveStatus === 204
            ? new Response(null, { status: 204 })
            : json({ error: "alerts are not configured", code: "push_unavailable" }, saveStatus);
        case "/api/profiles":
          return json({ profiles: [] });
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
        default:
          return json({ error: `unexpected ${pathname}` }, 404);
      }
    }),
  );
}

function mountApp(): void {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    // main.tsx mounts the Toaster beside the App; the warning toasts need it too.
    root?.render(createElement(Fragment, null, createElement(Toaster), createElement(App)));
  });
}

function unmountApp(): void {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
}

/** The app is up once the phone's tab bar has rendered. */
async function waitForBoard(): Promise<void> {
  await vi.waitFor(() => expect(document.querySelector('[aria-label="Inbox"]')).toBeTruthy(), {
    timeout: 15_000,
  });
}

/** Lets pending permission and key reads settle before asserting that nothing appeared. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

const prompt = () => document.querySelector<HTMLElement>('[aria-label="Alerts"]');

const promptButton = (name: string) =>
  [...(prompt()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent?.trim() === name,
  );

async function clickPromptButton(name: string): Promise<void> {
  const button = promptButton(name);
  if (!button) throw new Error(`the prompt has no ${name} button`);
  await act(async () => {
    button.click();
  });
}

async function waitForPromptGone(): Promise<void> {
  await vi.waitFor(() => expect(prompt()).toBeNull(), { timeout: 15_000 });
}

beforeEach(() => {
  requests = [];
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.sessionStorage.setItem("zelio.token", "test-token");
  window.localStorage.removeItem("zelio.alertPrompt");
});

afterEach(() => {
  unmountApp();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  Reflect.deleteProperty(window, "PushManager");
  window.localStorage.removeItem("zelio.alertPrompt");
  window.sessionStorage.clear();
});

describe("the paired phone's alert prompt", () => {
  it("asks at once when alerts are undecided, without opening the bell", async () => {
    installPhone();
    mountApp();
    await waitForBoard();

    await vi.waitFor(() => expect(promptButton("Enable alerts")).toBeTruthy(), {
      timeout: 15_000,
    });
    expect(document.querySelector('[role="dialog"][aria-label="Notifications"]')).toBeNull();
  });

  it("asks the browser on tap, then hides the prompt and the bell says Alerts are on", async () => {
    installPhone();
    mountApp();
    await waitForBoard();
    await vi.waitFor(() => expect(promptButton("Enable alerts")).toBeTruthy(), {
      timeout: 15_000,
    });

    await clickPromptButton("Enable alerts");
    await waitForPromptGone();
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledOnce();
    expect(requests).toContain("POST /api/push");

    const inbox = document.querySelector<HTMLButtonElement>('[aria-label="Inbox"]');
    await act(async () => inbox?.click());
    await vi.waitFor(
      () => {
        const panel = document.querySelector('[aria-label="Notifications"]');
        expect(panel?.textContent).toContain("Alerts are on");
      },
      { timeout: 15_000 },
    );
  });

  it("stays hidden when alerts are already on", async () => {
    installPhone({ permission: "granted", subscribed: true });
    mountApp();
    await waitForBoard();
    await settle();

    expect(prompt()).toBeNull();
    expect(requests).not.toContain("GET /api/push/key");
  });

  it("stays hidden when the browser has blocked notifications", async () => {
    installPhone({ permission: "denied" });
    mountApp();
    await waitForBoard();
    await settle();

    expect(prompt()).toBeNull();
    expect(requests).not.toContain("GET /api/push/key");
  });

  it("stays hidden when this browser cannot do push", async () => {
    installPhone({ noPushApi: true });
    mountApp();
    await waitForBoard();
    await settle();

    expect(prompt()).toBeNull();
    expect(requests).not.toContain("GET /api/push/key");
  });

  it("stays hidden when the board has no push keys", async () => {
    installPhone({ keyStatus: 503 });
    mountApp();
    await waitForBoard();
    await vi.waitFor(() => expect(requests).toContain("GET /api/push/key"), { timeout: 15_000 });
    await settle();

    expect(prompt()).toBeNull();
  });

  it("never shows on a desktop session", async () => {
    installPhone({ principal: "local" });
    mountApp();
    await waitForBoard();
    await settle();

    expect(prompt()).toBeNull();
    expect(requests).not.toContain("GET /api/push/key");
  });

  it("settles for good when the browser's permission is declined", async () => {
    installPhone({ browserAnswer: "default" });
    mountApp();
    await waitForBoard();
    await vi.waitFor(() => expect(promptButton("Enable alerts")).toBeTruthy(), {
      timeout: 15_000,
    });

    await clickPromptButton("Enable alerts");
    await waitForPromptGone();
    expect(document.body.textContent).toContain("Alerts are unavailable");
    expect(requests).not.toContain("POST /api/push");
    expect(window.localStorage.getItem("zelio.alertPrompt")).toBe("settled");

    unmountApp();
    mountApp();
    await waitForBoard();
    await settle();
    expect(prompt()).toBeNull();
  });

  it("settles for good when Not now is tapped", async () => {
    installPhone();
    mountApp();
    await waitForBoard();
    await vi.waitFor(() => expect(promptButton("Not now")).toBeTruthy(), { timeout: 15_000 });

    await clickPromptButton("Not now");
    expect(prompt()).toBeNull();
    expect(requests).not.toContain("POST /api/push");

    unmountApp();
    mountApp();
    await waitForBoard();
    await settle();
    expect(prompt()).toBeNull();
  });

  it("settles for good when saving the subscription fails", async () => {
    installPhone({ saveStatus: 503 });
    mountApp();
    await waitForBoard();
    await vi.waitFor(() => expect(promptButton("Enable alerts")).toBeTruthy(), {
      timeout: 15_000,
    });

    await clickPromptButton("Enable alerts");
    await waitForPromptGone();
    expect(requests).toContain("POST /api/push");
    expect(document.body.textContent).toContain("Alerts are unavailable");

    unmountApp();
    mountApp();
    await waitForBoard();
    await settle();
    expect(prompt()).toBeNull();
  });
});
