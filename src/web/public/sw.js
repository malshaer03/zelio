/*
 * The board shell, cached; the board itself, never cached.
 *
 * The build hash in the cache name is injected by vite.config.ts. A new deploy
 * gets a new cache name, and activate deletes every older shell cache.
 */
const CACHE = "zelio-shell-__BUILD__";
const SHELL = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/icons/apple-touch-icon.png",
];

const isPrivate = (pathname) =>
  pathname.startsWith("/api/") ||
  pathname.startsWith("/v1/") ||
  pathname === "/api" ||
  pathname === "/v1";

/** Hashed scripts and styles are part of the shell; nothing else is fetched. */
function referencedAssets(html) {
  const found = html.match(/\/assets\/[^"'<>\s]+/g) ?? [];
  return [...new Set(found)];
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const response = await fetch("/", { cache: "no-store" });
      const html = await response.clone().text();
      const assets = referencedAssets(html);
      await cache.put("/", response);
      await cache.addAll([...SHELL.slice(1), ...assets]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith("zelio-shell-") && name !== CACHE)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isPrivate(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch {
          return (await caches.match("/")) ?? Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      return cached ?? fetch(request);
    })(),
  );
});

function urlBase64ToUint8Array(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function keyToBase64url(key) {
  if (!key) return "";
  let binary = "";
  for (const byte of new Uint8Array(key)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }

  const title = typeof payload.title === "string" && payload.title ? payload.title : "Zelio";
  const body =
    typeof payload.body === "string" && payload.body ? payload.body : "A card moved on your board.";
  const tag = typeof payload.tag === "string" ? payload.tag : "zelio-board";
  const url = typeof payload.url === "string" && payload.url.startsWith("/") ? payload.url : "/";

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag,
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const requested = new URL(event.notification.data?.url ?? "/", self.location.origin);
  const target = (
    requested.origin === self.location.origin ? requested : new URL("/", self.location.origin)
  ).href;

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = clients.find(
        (client) => new URL(client.url).origin === self.location.origin,
      );
      if (existing) {
        await existing.focus();
        existing.postMessage({ type: "zelio-notification", url: target }, self.location.origin);
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

/*
 * The browser can rotate a subscription without the page being open. If the
 * worker only re-subscribed, the server would keep posting to an endpoint the
 * push service has already retired and every alert would vanish silently. The
 * old subscription carries the VAPID key; when it does not, the public key is
 * one unauthenticated fetch away.
 */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      let subscription = event.newSubscription;
      if (!subscription) {
        let key = event.oldSubscription?.options?.applicationServerKey ?? null;
        if (!key) {
          const response = await fetch("/api/push/key");
          if (!response.ok) return;
          key = urlBase64ToUint8Array((await response.json()).key);
        }
        subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        });
      }

      await fetch("/api/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: subscription.endpoint,
          keys: {
            p256dh: keyToBase64url(subscription.getKey("p256dh")),
            auth: keyToBase64url(subscription.getKey("auth")),
          },
          expirationTime: subscription.expirationTime ?? null,
        }),
      });
    })(),
  );
});
