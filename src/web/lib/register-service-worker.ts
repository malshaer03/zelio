/**
 * The Worker origin is the installed app; the Mac board is a local process on
 * plain http. A service worker there would only cache a tab that is already
 * local, and browsers refuse the registration anyway.
 */
export interface ServiceWorkerLocation {
  protocol: string;
  origin: string;
}

export function shouldRegisterServiceWorker(location: ServiceWorkerLocation): boolean {
  return location.protocol === "https:";
}

export function registerServiceWorker(location: ServiceWorkerLocation): void {
  if (!shouldRegisterServiceWorker(location)) return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {
    // The board still works; push is the only thing that needs the worker.
  });
}
