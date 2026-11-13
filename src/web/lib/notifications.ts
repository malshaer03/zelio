import { columnForState } from "../components/columns";
import type { State, Ticket } from "./api";

/** One card that moved between columns, kept for the bell and the toast. */
export interface TicketNotification {
  kind?: "planner-question";
  id: string;
  ticketId: string;
  /** The ticket title as it was when it moved. */
  title: string;
  from: State;
  to: State;
  /** A blocker reason, when the move was to Blocked. */
  note: string | null;
  createdAt: string;
  read: boolean;
}

export const MAX_NOTIFICATIONS = 40;

const STORAGE_KEY = "zelio.notifications";

const STATE_LABEL: Record<State, string> = {
  proposed: "Proposed",
  todo: "To Do",
  queued: "Queued",
  in_progress: "In Progress",
  blocked: "Blocked",
  review: "Review",
  done: "Complete",
  cancelled: "Cancelled",
  handed_off: "With your agent",
};

const STATES = new Set<string>(Object.keys(STATE_LABEL));

export function stateLabel(state: State): string {
  return STATE_LABEL[state];
}

/**
 * The board has five panels but eight states: proposed, todo and queued are
 * all the To Do panel. A card that changes state inside its own panel has not
 * moved, and pinging about it would be noise.
 */
export function isColumnMove(from: State, to: State): boolean {
  const before = columnForState(from);
  const after = columnForState(to);
  return Boolean(before && after && before.id !== after.id);
}

/** The notification for a move, or `null` when the card stayed put. */
export function moveNotification(ticket: Ticket, from: State): TicketNotification | null {
  if (!isColumnMove(from, ticket.state)) return null;

  return {
    id: `${ticket.id}:${ticket.state}:${ticket.updated_at}`,
    ticketId: ticket.id,
    title: ticket.title,
    from,
    to: ticket.state,
    note: ticket.blocker_reason?.trim() || null,
    createdAt: ticket.updated_at,
    read: false,
  };
}

/** Newest first, capped, and idempotent: an event replayed twice is one row. */
export function addNotification(
  current: TicketNotification[],
  next: TicketNotification,
): TicketNotification[] {
  if (current.some((item) => item.id === next.id)) return current;
  return [next, ...current].slice(0, MAX_NOTIFICATIONS);
}

export function unreadCount(items: TicketNotification[]): number {
  return items.filter((item) => !item.read).length;
}

export function markRead(items: TicketNotification[], id: string): TicketNotification[] {
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== id || item.read) return item;
    changed = true;
    return { ...item, read: true };
  });
  return changed ? next : items;
}

export function markAllRead(items: TicketNotification[]): TicketNotification[] {
  if (items.every((item) => item.read)) return items;
  return items.map((item) => (item.read ? item : { ...item, read: true }));
}

/**
 * The toast title says what happened, not which state came before. "Ready for
 * review" is the reason the notification exists; "Moved to Review" is the
 * bookkeeping.
 */
export function moveHeadline(item: Pick<TicketNotification, "to" | "kind">): string {
  if (item.kind === "planner-question") return "Planner needs your answer";
  switch (item.to) {
    case "review":
      return "Ready for review";
    case "blocked":
      return "Blocked";
    case "done":
      return "Complete";
    case "in_progress":
      return "Started";
    default:
      return `Moved to ${stateLabel(item.to)}`;
  }
}

/** "In Progress → Review", the line that makes a move legible in the panel. */
export function moveDetail(item: Pick<TicketNotification, "from" | "to" | "kind">): string {
  if (item.kind === "planner-question") return "Choose an option in the new-task dialog";
  return `${stateLabel(item.from)} → ${stateLabel(item.to)}`;
}

export function moveToastDescription(item: TicketNotification): string {
  if (item.to === "blocked" && item.note) return `${item.title} — ${item.note}`;
  return item.title;
}

export function webNotificationBody(item: TicketNotification): string {
  const detail = moveDetail(item);
  if (item.to === "blocked" && item.note) return `${detail} · ${item.note}`;
  return detail;
}

export type ToastType = "info" | "success" | "warning";

export function toastTypeFor(state: State): ToastType {
  if (state === "done") return "success";
  if (state === "blocked") return "warning";
  return "info";
}

/** Short, monotonic text for the panel: "just now", "4m ago", "Mar 3". */
export function notificationTime(createdAt: string, now = Date.now()): string {
  const time = new Date(createdAt).getTime();
  if (Number.isNaN(time)) return "";
  const elapsed = Math.max(0, now - time);
  if (elapsed < 60_000) return "just now";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`;
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function isStoredNotification(value: unknown): value is TicketNotification {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    typeof item.ticketId === "string" &&
    typeof item.title === "string" &&
    typeof item.from === "string" &&
    STATES.has(item.from) &&
    typeof item.to === "string" &&
    STATES.has(item.to) &&
    (item.note === null || typeof item.note === "string") &&
    typeof item.createdAt === "string" &&
    typeof item.read === "boolean"
  );
}

/**
 * The bell outlives a reload, but not the tab: a new `zelio` run gets a fresh
 * token, so it should get a fresh bell too rather than yesterday's moves.
 */
export function loadNotifications(): TicketNotification[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStoredNotification).slice(0, MAX_NOTIFICATIONS);
  } catch {
    return [];
  }
}

export function saveNotifications(items: TicketNotification[]): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_NOTIFICATIONS)));
  } catch {
    // Storage is a convenience; a full or blocked quota must not break the board.
  }
}
