import type { PushSubscriptionBody } from "./api";
import { webNotificationBody, type TicketNotification } from "./notifications";

export type NotificationPermissionState = NotificationPermission | "unsupported";

export function supportsWebNotifications(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function readNotificationPermission(): NotificationPermissionState {
  if (!supportsWebNotifications()) return "unsupported";
  return Notification.permission;
}

/**
 * Must be called from a user gesture: browsers ignore or block a permission
 * request made in the background, so the bell panel owns the button.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (!supportsWebNotifications()) return "unsupported";
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * A local notification, not a push. It only exists while this tab is open,
 * which is honest: the board itself is a local process, and a browser tab is
 * the only thing that can reach the person when the board changes.
 */
export function showWebNotification(item: TicketNotification, onOpen: () => void): boolean {
  if (readNotificationPermission() !== "granted") return false;
  try {
    const notification = new Notification(`Zelio · ${item.title}`, {
      body: webNotificationBody(item),
      tag: item.ticketId,
    });
    notification.addEventListener("click", () => {
      window.focus();
      onOpen();
      notification.close();
    });
    return true;
  } catch {
    // Some platforms expose Notification but refuse the constructor; the
    // toast is already on screen, so there is nothing to recover.
    return false;
  }
}

export type PushState = "unsupported" | "denied" | "granted" | "subscribed";

function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(ua)) return true;
  return /macintosh/i.test(ua) && "maxTouchPoints" in navigator && navigator.maxTouchPoints > 1;
}

/** An installed PWA has no browser chrome; iOS only allows push in that mode. */
export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches === true;
  return standalone || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function needsIosInstall(): boolean {
  return isIosDevice() && !isStandalonePwa();
}

export function supportsPushNotifications(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    "Notification" in window &&
    "PushManager" in window &&
    "serviceWorker" in navigator
  );
}

/** Null means the browser has not been asked yet, so the panel can offer Enable. */
export async function readPushState(): Promise<PushState | null> {
  if (!supportsPushNotifications()) return "unsupported";
  if (Notification.permission === "denied") return "denied";

  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) return "subscribed";
  } catch {
    return "unsupported";
  }

  return Notification.permission === "granted" ? "granted" : null;
}

const ALERT_PROMPT_KEY = "zelio.alertPrompt";

/**
 * The phone asks about alerts once. A dismissal, a decline or a failed enable
 * settles it, so a reload does not ask again; the bell still offers Enable.
 */
export function alertPromptSettled(): boolean {
  try {
    return window.localStorage.getItem(ALERT_PROMPT_KEY) === "settled";
  } catch {
    return false;
  }
}

export function settleAlertPrompt(): void {
  try {
    window.localStorage.setItem(ALERT_PROMPT_KEY, "settled");
  } catch {
    // Storage is refused (private mode): the prompt may come back on reload.
  }
}

export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function keyToBase64url(key: ArrayBuffer | null): string {
  if (!key) throw new Error("the push subscription is missing a key");
  let binary = "";
  for (const byte of new Uint8Array(key)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The body `/api/push` expects. The endpoint and keys stay out of the URL. */
export function pushSubscriptionBody(subscription: PushSubscription): {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime: number | null;
} {
  return {
    endpoint: subscription.endpoint,
    keys: {
      p256dh: keyToBase64url(subscription.getKey("p256dh")),
      auth: keyToBase64url(subscription.getKey("auth")),
    },
    expirationTime: subscription.expirationTime,
  };
}

export interface PushSubscribeResult {
  state: PushState;
  subscription: PushSubscription | null;
}

/** The browser's current subscription, if the worker is active and one exists. */
export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!supportsPushNotifications()) return null;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    return (await registration?.pushManager.getSubscription()) ?? null;
  } catch {
    return null;
  }
}

/**
 * The server learns about a subscription only when the person taps Enable. If
 * that record is later lost — a redeploy before VAPID was configured, a DO that
 * was reset, a device re-paired under the same browser — the browser still has
 * a healthy subscription and the panel would say "Alerts are on" while nothing
 * arrives. Re-posting the same endpoint is idempotent server-side, so the page
 * does it on load and on focus. The endpoint, not the keys, is the identity.
 *
 * Returns the endpoint now known to the server; the caller keeps it so a focus
 * does not write the same record again.
 */
export async function resyncPushSubscription(
  subscribe: (body: PushSubscriptionBody) => Promise<void>,
  lastSyncedEndpoint: string | null,
): Promise<string | null> {
  const subscription = await currentPushSubscription();
  if (!subscription || subscription.endpoint === lastSyncedEndpoint) {
    return lastSyncedEndpoint;
  }
  await subscribe(pushSubscriptionBody(subscription));
  return subscription.endpoint;
}

/** Must be called from the bell's click: the permission prompt needs a gesture. */
export async function subscribeToPush(publicKey: string): Promise<PushSubscribeResult> {
  if (!supportsPushNotifications()) return { state: "unsupported", subscription: null };

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return {
      state: permission === "denied" ? "denied" : "granted",
      subscription: null,
    };
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    if (existing) return { state: "subscribed", subscription: existing };

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    return { state: "subscribed", subscription };
  } catch {
    return { state: "unsupported", subscription: null };
  }
}

export async function unsubscribeFromPush(): Promise<boolean> {
  if (!supportsPushNotifications()) return true;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    return subscription ? await subscription.unsubscribe() : true;
  } catch {
    return false;
  }
}
