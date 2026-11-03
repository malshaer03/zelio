import { useCallback, useEffect, useRef, useState } from "react";

import { toast } from "../components/ui/toast";
import type { State, Ticket } from "./api";
import {
  addNotification,
  loadNotifications,
  markAllRead as markAllAsRead,
  markRead,
  moveHeadline,
  moveNotification,
  moveToastDescription,
  saveNotifications,
  toastTypeFor,
  unreadCount,
  type TicketNotification,
} from "./notifications";
import {
  readNotificationPermission,
  requestNotificationPermission,
  showWebNotification,
  type NotificationPermissionState,
} from "./web-notifications";

export interface NotificationCenterState {
  items: TicketNotification[];
  unread: number;
  permission: NotificationPermissionState;
  /** Called by the board when a card changes column. */
  notifyMove: (ticket: Ticket, from: State) => void;
  markAllRead: () => void;
  clear: () => void;
  enableWebNotifications: () => Promise<void>;
}

/**
 * The bell's memory. It is deliberately client-side: the moves come from the
 * board's SSE stream, and a notification is about what this person has seen,
 * not what the database knows.
 */
export function useNotifications(
  onOpenTicket: (ticketId: string) => void,
): NotificationCenterState {
  const [items, setItems] = useState<TicketNotification[]>(loadNotifications);
  const [permission, setPermission] = useState<NotificationPermissionState>(
    readNotificationPermission,
  );

  // The toast and the native notification are created from an SSE callback;
  // it must always call the latest opener, without reopening the stream.
  const openRef = useRef(onOpenTicket);
  useEffect(() => {
    openRef.current = onOpenTicket;
  }, [onOpenTicket]);

  useEffect(() => {
    saveNotifications(items);
  }, [items]);

  // Permission can change in browser settings while the tab stays open.
  useEffect(() => {
    const sync = () => setPermission(readNotificationPermission());
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  const notifyMove = useCallback((ticket: Ticket, from: State) => {
    const record = moveNotification(ticket, from);
    if (!record) return;

    setItems((current) => addNotification(current, record));

    toast.add({
      id: record.id,
      type: toastTypeFor(record.to),
      title: moveHeadline(record),
      description: moveToastDescription(record),
      actionProps: {
        children: "View",
        onClick: () => {
          setItems((current) => markRead(current, record.id));
          toast.close(record.id);
          openRef.current(record.ticketId);
        },
      },
    });

    showWebNotification(record, () => {
      setItems((current) => markRead(current, record.id));
      openRef.current(record.ticketId);
    });
  }, []);

  const markAllRead = useCallback(() => {
    setItems((current) => markAllAsRead(current));
  }, []);

  const clear = useCallback(() => setItems([]), []);

  const enableWebNotifications = useCallback(async () => {
    const next = await requestNotificationPermission();
    setPermission(next);

    if (next === "granted") {
      toast.add({
        type: "success",
        title: "Desktop alerts on",
        description: "You'll hear about a card when it changes column.",
      });
    } else if (next === "denied") {
      toast.add({
        type: "warning",
        title: "Desktop alerts blocked",
        description: "Allow notifications for this site in your browser settings.",
      });
    }
  }, []);

  return {
    items,
    unread: unreadCount(items),
    permission,
    notifyMove,
    markAllRead,
    clear,
    enableWebNotifications,
  };
}
