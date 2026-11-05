import { afterEach, describe, expect, it, vi } from "vitest";

import { createApi } from "../src/web/lib/api.js";
import {
  currentPushSubscription,
  isStandalonePwa,
  pushSubscriptionBody,
  readPushState,
  resyncPushSubscription,
  subscribeToPush,
  unsubscribeFromPush,
} from "../src/web/lib/web-notifications.js";

function notificationApi(permission: NotificationPermission = "default") {
  const requestPermission = vi.fn(async () => (permission === "default" ? "granted" : permission));
  const ctor = Object.assign(function Notification() {}, {
    permission,
    requestPermission,
  });
  return { ctor, requestPermission };
}

function fakeSubscription() {
  return {
    endpoint: "https://push.example.test/send/abc",
    expirationTime: null,
    getKey: (name: string) =>
      name === "p256dh" ? new Uint8Array([1, 2, 3]).buffer : new Uint8Array([4, 5]).buffer,
    unsubscribe: vi.fn(async () => true),
  };
}

function installPushGlobals(
  options: { permission?: NotificationPermission; subscribed?: boolean } = {},
) {
  const n = notificationApi(options.permission ?? "default");
  const subscription = fakeSubscription();
  const subscribe = vi.fn(async () => subscription);
  const getSubscription = vi.fn(async () => (options.subscribed ? subscription : null));
  const registration = { pushManager: { subscribe, getSubscription } };

  vi.stubGlobal("Notification", n.ctor);
  vi.stubGlobal("window", {
    Notification: n.ctor,
    PushManager: Object,
    matchMedia: () => ({ matches: false }),
  });
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Macintosh)",
    maxTouchPoints: 0,
    serviceWorker: {
      getRegistration: vi.fn(async () => registration),
      ready: Promise.resolve(registration),
    },
  });

  return { subscription, subscribe, getSubscription, requestPermission: n.requestPermission };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("phone push subscription", () => {
  it("asks permission, subscribes, and serializes the endpoint and keys", async () => {
    const fake = installPushGlobals();
    const result = await subscribeToPush("AQID");

    expect(fake.requestPermission).toHaveBeenCalledOnce();
    expect(fake.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: new Uint8Array([1, 2, 3]),
    });
    expect(result.state).toBe("subscribed");
    expect(result.subscription).toBe(fake.subscription);
    expect(pushSubscriptionBody(result.subscription as PushSubscription)).toEqual({
      endpoint: "https://push.example.test/send/abc",
      keys: { p256dh: "AQID", auth: "BAU" },
      expirationTime: null,
    });
  });

  it("reads an existing subscription without asking again", async () => {
    installPushGlobals({ permission: "granted", subscribed: true });
    await expect(readPushState()).resolves.toBe("subscribed");
  });

  it("reports a denied permission and does not subscribe", async () => {
    const fake = installPushGlobals({ permission: "denied" });
    const result = await subscribeToPush("AQID");

    expect(result).toEqual({ state: "denied", subscription: null });
    expect(fake.subscribe).not.toHaveBeenCalled();
  });

  it("unsubscribes the browser subscription", async () => {
    const fake = installPushGlobals({ permission: "granted", subscribed: true });
    await expect(unsubscribeFromPush()).resolves.toBe(true);
    expect(fake.subscription.unsubscribe).toHaveBeenCalledOnce();
  });

  it("detects an installed standalone display mode", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone)", maxTouchPoints: 5 });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    expect(isStandalonePwa()).toBe(true);
  });
});

describe("keeping the server in step with the browser", () => {
  it("finds an existing subscription without prompting", async () => {
    const fake = installPushGlobals({ permission: "granted", subscribed: true });
    await expect(currentPushSubscription()).resolves.toBe(fake.subscription);
    expect(fake.requestPermission).not.toHaveBeenCalled();
  });

  it("re-posts an existing subscription once and then stays quiet", async () => {
    installPushGlobals({ permission: "granted", subscribed: true });
    const subscribe = vi.fn(async () => undefined);

    await expect(resyncPushSubscription(subscribe, null)).resolves.toBe(
      "https://push.example.test/send/abc",
    );
    expect(subscribe).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledWith({
      endpoint: "https://push.example.test/send/abc",
      keys: { p256dh: "AQID", auth: "BAU" },
      expirationTime: null,
    });

    // The same endpoint on the next focus is already on the server.
    await expect(
      resyncPushSubscription(subscribe, "https://push.example.test/send/abc"),
    ).resolves.toBe("https://push.example.test/send/abc");
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it("does nothing when the browser has no subscription", async () => {
    installPushGlobals({ permission: "granted" });
    const subscribe = vi.fn(async () => undefined);

    await expect(resyncPushSubscription(subscribe, null)).resolves.toBeNull();
    expect(subscribe).not.toHaveBeenCalled();
  });
});

describe("the push API calls", () => {
  it("sends the subscription in a body and deletes it with an origin-safe write", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    });

    const api = createApi("");
    const body = {
      endpoint: "https://push.example.test/send/abc",
      keys: { p256dh: "p256dh-key", auth: "auth-secret" },
    };
    await api.subscribePush(body);
    await api.unsubscribePush();

    expect(calls.map((call) => [call.url, call.init.method])).toEqual([
      ["/api/push", "POST"],
      ["/api/push", "DELETE"],
    ]);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(body);
    expect(calls[0]?.url).not.toContain("push.example.test");
  });

  it("reports the key endpoint's 503 as an unavailable board", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: "alerts are not configured", code: "push_unavailable" },
        { status: 503 },
      ),
    );

    await expect(createApi("").pushKey()).rejects.toMatchObject({
      status: 503,
      code: "push_unavailable",
    });
  });
});
