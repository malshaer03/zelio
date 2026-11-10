import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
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

  it("delivers same-origin targets to existing windows and opens otherwise, never external targets", async () => {
    const listeners = new Map<string, (event: any) => void>();
    const self = {
      location: { origin: "https://zelio.test" },
      addEventListener: (type: string, listener: (event: any) => void) =>
        listeners.set(type, listener),
      clients: {
        matchAll: vi.fn(async (): Promise<any[]> => []),
        openWindow: vi.fn(async () => undefined),
      },
    };
    runInNewContext(worker, { self, URL });
    const click = listeners.get("notificationclick")!;
    const notification = { data: { url: "/#/board?ticket=T-1" }, close: vi.fn() };
    let pending: Promise<unknown> = Promise.resolve();
    const waitUntil = (promise: Promise<unknown>) => {
      pending = promise;
    };

    const existing = {
      url: "https://zelio.test/#/board",
      focus: vi.fn(async () => undefined),
      postMessage: vi.fn(),
    };
    self.clients.matchAll.mockResolvedValueOnce([existing]);
    click({ notification, waitUntil });
    await pending;
    expect(existing.postMessage).toHaveBeenCalledWith(
      { type: "zelio-notification", url: "https://zelio.test/#/board?ticket=T-1" },
      "https://zelio.test",
    );
    expect(self.clients.openWindow).not.toHaveBeenCalled();

    self.clients.matchAll.mockResolvedValueOnce([]);
    click({ notification, waitUntil });
    await pending;
    expect(self.clients.openWindow).toHaveBeenCalledWith("https://zelio.test/#/board?ticket=T-1");

    self.clients.matchAll.mockResolvedValueOnce([]);
    click({
      notification: { ...notification, data: { url: "https://evil.test/" } },
      waitUntil,
    });
    await pending;
    expect(self.clients.openWindow).toHaveBeenLastCalledWith("https://zelio.test/");
    expect(self.clients.openWindow).not.toHaveBeenCalledWith("https://evil.test/");
  });

  it("re-registers a rotated subscription with the board", () => {
    expect(worker).toContain('addEventListener("pushsubscriptionchange"');
    expect(worker).toContain('fetch("/api/push/key")');
    expect(worker).toContain('fetch("/api/push"');
  });
});
