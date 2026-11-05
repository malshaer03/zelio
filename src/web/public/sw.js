/*
 * The board shell, cached; the board itself, never cached.
 *
 * __BUILD__ is replaced with the build hash by vite.config.ts. A new deploy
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
  const target = new URL(event.notification.data?.url ?? "/", self.location.origin).href;

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = clients.find(
        (client) => client.url === target || new URL(client.url).origin === self.location.origin,
      );
      if (existing) {
        await existing.focus();
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
