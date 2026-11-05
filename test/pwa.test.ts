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
