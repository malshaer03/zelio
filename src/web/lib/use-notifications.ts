import { useCallback, useEffect, useRef, useState } from "react";

import { toast } from "../components/ui/toast";
import { BoardError, type State, type Ticket } from "./api";
import type { createApi } from "./api";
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
  alertPromptSettled,
  needsIosInstall,
  pushSubscriptionBody,
  readNotificationPermission,
  readPushState,
  requestNotificationPermission,
  resyncPushSubscription,
  settleAlertPrompt,
  showWebNotification,
  subscribeToPush,
  unsubscribeFromPush,
  type NotificationPermissionState,
  type PushState,
} from "./web-notifications";

type Api = ReturnType<typeof createApi>;

export interface NotificationCenterState {
  items: TicketNotification[];
  unread: number;
  permission: NotificationPermissionState;
  /** Separate from the browser permission: this is whether push is live. */
  push: PushState | null;
  /** The Worker has no VAPID keys, so the panel says so instead of failing. */
  pushUnavailable: boolean;
  iosInstallRequired: boolean;
  /** On the paired phone, while alerts are undecided: the board asks at once. */
  promptVisible: boolean;
  dismissPushPrompt: () => void;
  /** Called by the board when a card changes column. */
  notifyMove: (ticket: Ticket, from: State) => void;
  notifyPlannerQuestion: (session: string, title: string) => void;
  markAllRead: () => void;
  clear: () => void;
  enableWebNotifications: () => Promise<void>;
  enablePush: () => Promise<void>;
  disablePush: () => Promise<void>;
  sendTestPush: () => Promise<void>;
}

/**
 * The bell's memory. It is deliberately client-side: the moves come from the
 * board's snapshots, and a notification is about what this person has seen,
 * not what the database knows.
 */
export function useNotifications(
  onOpenTicket: (ticketId: string) => void,
  options: { canPush?: boolean; api?: Api } = {},
): NotificationCenterState {
  const [items, setItems] = useState<TicketNotification[]>(loadNotifications);
  const [permission, setPermission] = useState<NotificationPermissionState>(
    readNotificationPermission,
  );
  const [push, setPush] = useState<PushState | null>(null);
  const [pushUnavailable, setPushUnavailable] = useState(false);
  const [promptSettled, setPromptSettled] = useState(alertPromptSettled);
  /** The VAPID key, fetched before the tap so Enable can ask the browser at once. */
  const pushKey = useRef<string | null>(null);
  const [pushKeyReady, setPushKeyReady] = useState(false);
  /** The endpoint the server already knows, so focus does not rewrite it. */
  const syncedEndpoint = useRef<string | null>(null);
  const iosInstallRequired = needsIosInstall();

  // The toast and the native notification are created from a snapshot callback;
  // it must always call the latest opener, without resubscribing.
  const openRef = useRef(onOpenTicket);
  useEffect(() => {
    openRef.current = onOpenTicket;
  }, [onOpenTicket]);

  // Push and the local constructor are mutually exclusive for the same move:
  // a subscribed phone already receives the background notification.
  const pushRef = useRef(push);
  useEffect(() => {
    pushRef.current = push;
  }, [push]);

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

  useEffect(() => {
    if (!options.canPush) {
      setPush(null);
      return;
    }
    let cancelled = false;
    const api = options.api;
    const probeKey = async (client: Api) => {
      if (pushKey.current) return;
      try {
        pushKey.current = await client.pushKey();
        if (!cancelled) setPushKeyReady(true);
      } catch (cause) {
        // A board without VAPID keys never shows the prompt, as the bell says.
        if (!cancelled && cause instanceof BoardError && cause.status === 503) {
          setPushUnavailable(true);
        }
      }
    };
    const sync = () => {
      void (async () => {
        const next = await readPushState();
        if (cancelled) return;
        setPush(next);
        if ((next === null || next === "granted") && api && !alertPromptSettled()) {
          void probeKey(api);
        }
        if (next !== "subscribed" || !api) return;
        try {
          const endpoint = await resyncPushSubscription(
            (body) => api.subscribePush(body),
            syncedEndpoint.current,
          );
          if (!cancelled) syncedEndpoint.current = endpoint;
        } catch {
          // The browser subscription is still the source of truth; the next
          // focus retries. A revoked device is reported by the board itself.
        }
      })();
    };
    sync();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [options.canPush, options.api]);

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

    if (pushRef.current !== "subscribed") {
      showWebNotification(record, () => {
        setItems((current) => markRead(current, record.id));
        openRef.current(record.ticketId);
      });
    }
  }, []);

  const markAllRead = useCallback(() => {
    setItems((current) => markAllAsRead(current));
  }, []);

  const notifyPlannerQuestion = useCallback(
    (session: string, title: string) => {
      const record: TicketNotification = {
        id: `planner:${session}:${Date.now()}`,
        kind: "planner-question",
        ticketId: "",
        title,
        from: "proposed",
        to: "proposed",
        note: null,
        createdAt: new Date().toISOString(),
        read: false,
      };
      setItems((current) => addNotification(current, record));
      toast.add({ type: "info", title: "Planner needs your answer", description: title });

      // A subscribed browser receives push in the background; otherwise use the
      // local browser notification, just as for a ticket move.
      if (pushRef.current !== "subscribed") showWebNotification(record, () => undefined);

      void options.api?.plannerQuestion(session).catch((cause: unknown) => {
        toast.add({
          type: "warning",
          title: "Phone alert unavailable",
          description: cause instanceof Error ? cause.message : "Could not forward the alert",
        });
      });
    },
    [options.api],
  );

  const clear = useCallback(() => setItems([]), []);

  const settlePrompt = useCallback(() => {
    settleAlertPrompt();
    setPromptSettled(true);
  }, []);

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

  const enablePush = useCallback(async () => {
    if (!options.canPush || !options.api) return;

    try {
      // A cached key keeps the tap and the browser's permission prompt together.
      const key = pushKey.current ?? (await options.api.pushKey());
      const result = await subscribeToPush(key);
      setPush(result.state);
      setPermission(readNotificationPermission());

      if (result.state === "denied") {
        settlePrompt();
        toast.add({
          type: "warning",
          title: "Alerts blocked",
          description: "Allow notifications for this app in your browser settings.",
        });
        return;
      }
      if (result.state !== "subscribed" || !result.subscription) {
        settlePrompt();
        toast.add({
          type: "warning",
          title: "Alerts are unavailable",
          description: "This browser cannot receive background notifications.",
        });
        return;
      }

      await options.api.subscribePush(pushSubscriptionBody(result.subscription));
      toast.add({
        type: "success",
        title: "Alerts are on",
        description: "You'll hear about a card move even when this app is closed.",
      });
    } catch (cause) {
      // The browser may hold a subscription the board never saved: not "on".
      settlePrompt();
      setPush("granted");
      if (cause instanceof BoardError && cause.status === 503) {
        setPushUnavailable(true);
        toast.add({
          type: "warning",
          title: "Alerts are unavailable",
          description: "This board has not been configured for push notifications.",
        });
        return;
      }
      toast.add({
        type: "warning",
        title: "Alerts could not be enabled",
        description: "Nothing was saved. Try again from this screen.",
      });
    }
  }, [options.api, options.canPush, settlePrompt]);

  const disablePush = useCallback(async () => {
    try {
      await unsubscribeFromPush();
      await options.api?.unsubscribePush();
      toast.add({
        type: "success",
        title: "Alerts are off",
        description: "This device will not receive background notifications.",
      });
    } catch {
      toast.add({
        type: "warning",
        title: "Alerts could not be disabled",
        description: "The browser subscription may still be active.",
      });
    } finally {
      // A deliberate turn-off is a decision: the phone does not ask again.
      settlePrompt();
      setPush(null);
      setPermission(readNotificationPermission());
    }
  }, [options.api, settlePrompt]);

  const sendTestPush = useCallback(async () => {
    if (!options.canPush || !options.api) return;
    try {
      await options.api.testPush();
      toast.add({
        type: "success",
        title: "Test sent",
        description: "It should arrive in a second.",
      });
    } catch (cause) {
      toast.add({
        type: "warning",
        title: "Could not send a test",
        description: cause instanceof Error ? cause.message : "Try again from this screen.",
      });
    }
  }, [options.api, options.canPush]);

  return {
    items,
    unread: unreadCount(items),
    permission,
    push,
    pushUnavailable,
    iosInstallRequired,
    promptVisible:
      Boolean(options.canPush) &&
      pushKeyReady &&
      !promptSettled &&
      !pushUnavailable &&
      !iosInstallRequired &&
      (push === null || push === "granted"),
    dismissPushPrompt: settlePrompt,
    notifyMove,
    notifyPlannerQuestion,
    markAllRead,
    clear,
    enableWebNotifications,
    enablePush,
    disablePush,
    sendTestPush,
  };
}
