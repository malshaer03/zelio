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
