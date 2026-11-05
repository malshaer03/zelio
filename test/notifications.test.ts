import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Ticket } from "../src/web/lib/api.js";
import {
  MAX_NOTIFICATIONS,
  addNotification,
  isColumnMove,
  loadNotifications,
  markAllRead,
  markRead,
  moveDetail,
  moveHeadline,
  moveNotification,
  notificationTime,
  saveNotifications,
  toastTypeFor,
  unreadCount,
  type TicketNotification,
} from "../src/web/lib/notifications.js";
import { TopBar } from "../src/web/components/top-bar.js";

function ticket(patch: Partial<Ticket> = {}): Ticket {
  return {
    id: "T-1",
    title: "Watch the board move",
    goal: "Notify me when a card changes column.",
    out_of_scope: "Push notifications.",
    acceptance: "A toast, a bell badge, and a desktop alert.",
    likely_files: ["src/web/App.tsx"],
    attachments: [],
    state: "review",
    profile: "developer",
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    created_at: "2026-11-03T00:00:00.000Z",
    updated_at: "2026-11-03T00:05:00.000Z",
    confirmed_at: "2026-11-03T00:00:00.000Z",
    ...patch,
  };
}

function notification(patch: Partial<TicketNotification> = {}): TicketNotification {
  return {
    id: "T-1:review:2026-11-03T00:05:00.000Z",
    ticketId: "T-1",
    title: "Watch the board move",
    from: "in_progress",
    to: "review",
    note: null,
    createdAt: "2026-11-03T00:05:00.000Z",
    read: false,
    ...patch,
  };
}

const noopNotifications = {
  items: [] as TicketNotification[],
  unread: 0,
  permission: "default" as const,
  canPush: false,
  push: null,
  pushUnavailable: false,
  iosInstallRequired: false,
  onMarkAllRead: () => undefined,
  onClear: () => undefined,
  onEnable: () => undefined,
  onEnablePush: () => undefined,
  onDisablePush: () => undefined,
  onTestPush: () => undefined,
  onSelect: () => undefined,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("what counts as a move", () => {
  it("treats the To Do states as one panel", () => {
    expect(isColumnMove("proposed", "todo")).toBe(false);
    expect(isColumnMove("todo", "queued")).toBe(false);
    expect(isColumnMove("queued", "proposed")).toBe(false);
  });

  it("counts a change of column", () => {
    expect(isColumnMove("queued", "in_progress")).toBe(true);
    expect(isColumnMove("in_progress", "review")).toBe(true);
    expect(isColumnMove("review", "done")).toBe(true);
    expect(isColumnMove("blocked", "in_progress")).toBe(true);
  });

  it("does not notify for a state the board does not show", () => {
    expect(isColumnMove("todo", "cancelled")).toBe(false);
  });

  it("builds a record only for a column move", () => {
    expect(moveNotification(ticket({ state: "todo" }), "queued")).toBeNull();

    const record = moveNotification(ticket(), "in_progress");
    expect(record).toMatchObject({
      ticketId: "T-1",
      title: "Watch the board move",
      from: "in_progress",
      to: "review",
      read: false,
    });
  });

  it("keeps the blocker reason that explains a Blocked move", () => {
    const record = moveNotification(
      ticket({ state: "blocked", blocker_reason: "Needs an API key" }),
      "in_progress",
    );
    expect(record?.note).toBe("Needs an API key");
  });
});

describe("the notification list", () => {
  it("puts the newest first and ignores a replay", () => {
    const first = notification();
    const second = notification({ id: "T-2:blocked:x", ticketId: "T-2", to: "blocked" });

    const list = addNotification(addNotification([], first), second);
    expect(list.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(addNotification(list, second)).toBe(list);
  });

  it("caps the history", () => {
    let list: TicketNotification[] = [];
    for (let index = 0; index < MAX_NOTIFICATIONS + 5; index += 1) {
      list = addNotification(list, notification({ id: `n-${index}` }));
    }
    expect(list).toHaveLength(MAX_NOTIFICATIONS);
    expect(list[0]?.id).toBe(`n-${MAX_NOTIFICATIONS + 4}`);
  });

  it("counts and clears unread state", () => {
    const list = [notification(), notification({ id: "n-2" }), notification({ id: "n-3" })];
    expect(unreadCount(list)).toBe(3);

    const oneRead = markRead(list, "n-2");
    expect(unreadCount(oneRead)).toBe(2);
    expect(oneRead.find((item) => item.id === "n-2")?.read).toBe(true);
    expect(markRead(oneRead, "missing")).toBe(oneRead);

    expect(unreadCount(markAllRead(oneRead))).toBe(0);
  });
});

describe("the notification's words", () => {
  it("says what happened", () => {
    expect(moveHeadline(notification({ to: "review" }))).toBe("Ready for review");
    expect(moveHeadline(notification({ to: "blocked" }))).toBe("Blocked");
    expect(moveHeadline(notification({ to: "done" }))).toBe("Complete");
    expect(moveHeadline(notification({ to: "in_progress" }))).toBe("Started");
    expect(moveDetail(notification({ from: "blocked", to: "in_progress" }))).toBe(
      "Blocked → In Progress",
    );
  });

  it("picks a toast tone per destination", () => {
    expect(toastTypeFor("done")).toBe("success");
    expect(toastTypeFor("blocked")).toBe("warning");
    expect(toastTypeFor("review")).toBe("info");
  });

  it("formats recent times without a clock", () => {
    const now = Date.parse("2026-11-03T00:10:00.000Z");
    expect(notificationTime("2026-11-03T00:09:30.000Z", now)).toBe("just now");
    expect(notificationTime("2026-11-03T00:04:00.000Z", now)).toBe("6m ago");
    expect(notificationTime("2026-11-02T22:10:00.000Z", now)).toBe("2h ago");
    expect(notificationTime("not a date", now)).toBe("");
  });
});

describe("notification storage", () => {
  it("round-trips the list through the session store", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    });

    saveNotifications([notification()]);
    expect(loadNotifications()).toEqual([notification()]);
  });

  it("drops rows that do not look like notifications", () => {
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: () =>
          JSON.stringify([
            {
              id: "ok",
              ticketId: "T-1",
              title: "x",
              from: "todo",
              to: "done",
              note: null,
              createdAt: "x",
              read: false,
            },
            { id: "bad", to: "not-a-state" },
          ]),
        setItem: () => undefined,
      },
    });

    expect(loadNotifications()).toHaveLength(1);
  });
});

describe("the bell in the top bar", () => {
  it("shows the unread count on the icon", () => {
    const html = renderToStaticMarkup(
      createElement(TopBar, {
        connected: true,
        repoName: "zelio",
        onSearch: () => undefined,
        onNewTask: () => undefined,
        notifications: { ...noopNotifications, unread: 2 },
      }),
    );

    expect(html).toContain('aria-label="Notifications, 2 unread"');
    expect(html).toContain("data-notification-badge");
    expect(html).toContain(">2</span>");
  });

  it("has no badge when everything is read", () => {
    const html = renderToStaticMarkup(
      createElement(TopBar, {
        connected: true,
        repoName: "zelio",
        onSearch: () => undefined,
        onNewTask: () => undefined,
        notifications: noopNotifications,
      }),
    );

    expect(html).toContain('aria-label="Notifications"');
    expect(html).not.toContain("data-notification-badge");
  });
});

describe("the board top bar", () => {
  it("names the git repo instead of Main Board and has no star control", () => {
    const html = renderToStaticMarkup(
      createElement(TopBar, {
        connected: true,
        repoName: "zelio",
        onSearch: () => undefined,
        onNewTask: () => undefined,
        notifications: noopNotifications,
      }),
    );

    expect(html).toContain(">zelio</span>");
    expect(html).not.toContain("Main Board");
    expect(html).not.toContain("Star this board");
    expect(html).not.toContain('aria-label="Board view"');
    expect(html).not.toContain("Timeline");
    expect(html).toContain('aria-label="Search tickets"');
    expect(html).toContain('aria-label="New task"');
  });
});
