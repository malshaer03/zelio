import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  registerServiceWorker,
  shouldRegisterServiceWorker,
} from "../src/web/lib/register-service-worker.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("service worker registration", () => {
  it("registers only on the Worker's https origin", () => {
    expect(
      shouldRegisterServiceWorker({ protocol: "https:", origin: "https://api.zelio.test" }),
    ).toBe(true);
    expect(
      shouldRegisterServiceWorker({ protocol: "http:", origin: "http://127.0.0.1:7400" }),
    ).toBe(false);
  });

  it("does not touch the service worker API on the local Mac board", () => {
    const register = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { serviceWorker: { register } });

    registerServiceWorker({ protocol: "http:", origin: "http://127.0.0.1:7400" });
    expect(register).not.toHaveBeenCalled();
  });

  it("registers /sw.js on https", () => {
    const register = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { serviceWorker: { register } });

    registerServiceWorker({ protocol: "https:", origin: "https://api.zelio.test" });
    expect(register).toHaveBeenCalledWith("/sw.js");
  });
});

describe("the push worker", () => {
  const source = readFileSync(fileURLToPath(new URL("../src/web/public/sw.js", import.meta.url)));
  const worker = source.toString("utf8");

  it("shows a notification for a push", () => {
    expect(worker).toContain('addEventListener("push"');
    expect(worker).toContain("self.registration.showNotification");
  });

  it("re-registers a rotated subscription with the board", () => {
    expect(worker).toContain('addEventListener("pushsubscriptionchange"');
    expect(worker).toContain('fetch("/api/push/key")');
    expect(worker).toContain('fetch("/api/push"');
  });
});

/**
 * Runs sw.js against a fake `self` and returns the notificationclick handler's
 * promise, so the tap is judged by what the worker does to the window list.
 */
describe("tapping a notification", () => {
  const source = readFileSync(fileURLToPath(new URL("../src/web/public/sw.js", import.meta.url)));
  const origin = "https://api.zelio.test";

  async function tap(url: string, windows: unknown[]) {
    const handlers = new Map<string, (event: unknown) => void>();
    const self = {
      location: { origin },
      addEventListener: (type: string, handler: (event: unknown) => void) =>
        handlers.set(type, handler),
      clients: {
        matchAll: vi.fn(async () => windows),
        openWindow: vi.fn(async () => null),
      },
    };
    new Function("self", "URL", "atob", "btoa", source.toString("utf8"))(self, URL, atob, btoa);

    let pending: Promise<unknown> = Promise.resolve();
    handlers.get("notificationclick")!({
      notification: { data: { url }, close: vi.fn() },
      waitUntil: (work: Promise<unknown>) => (pending = work),
    });
    await pending;
    return self.clients;
  }

  it("navigates an open window to the ticket, then focuses it", async () => {
    const window = {
      url: `${origin}/`,
      focus: vi.fn(async () => window),
      navigate: vi.fn(async () => window),
    };
    const clients = await tap("/#/ticket/T-7", [window]);

    expect(window.navigate).toHaveBeenCalledWith(`${origin}/#/ticket/T-7`);
    expect(window.focus).toHaveBeenCalledOnce();
    expect(window.navigate.mock.invocationCallOrder[0]).toBeLessThan(
      window.focus.mock.invocationCallOrder[0]!,
    );
    expect(clients.openWindow).not.toHaveBeenCalled();
  });

  it("opens a new window on the ticket when none is open", async () => {
    const clients = await tap("/#/ticket/T-7", []);

    expect(clients.openWindow).toHaveBeenCalledWith(`${origin}/#/ticket/T-7`);
  });
});
