import { useEffect, useRef, useState } from "react";
import { Bell, BellOff, Check, Trash2 } from "lucide-react";

import type { NotificationPermissionState, PushState } from "../lib/web-notifications";
import {
  moveDetail,
  moveHeadline,
  notificationTime,
  type TicketNotification,
} from "../lib/notifications";
import { cn } from "../lib/utils";
import { columnForState } from "./columns";

export interface NotificationBellProps {
  connected: boolean;
  /** Render the notification list as a page instead of a popover. */
  inline?: boolean;
  items: TicketNotification[];
  unread: number;
  permission: NotificationPermissionState;
  /** Push is only offered on the Worker's tunnel session, never on the Mac. */
  canPush: boolean;
  push: PushState | null;
  pushUnavailable: boolean;
  iosInstallRequired: boolean;
  /** Opening the panel is reading it: the badge clears. */
  onMarkAllRead: () => void;
  onClear: () => void;
  onEnable: () => void;
  onEnablePush: () => void;
  onDisablePush: () => void;
  onTestPush: () => void;
  onSelect: (ticketId: string) => void;
}

export function NotificationBell({
  connected,
  inline = false,
  items,
  unread,
  permission,
  canPush,
  push,
  pushUnavailable,
  iosInstallRequired,
  onMarkAllRead,
  onClear,
  onEnable,
  onEnablePush,
  onDisablePush,
  onTestPush,
  onSelect,
}: NotificationBellProps) {
  const [expanded, setOpen] = useState(false);
  const open = inline || expanded;
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (inline) onMarkAllRead();
  }, [inline, onMarkAllRead]);

  useEffect(() => {
    if (!open || inline) return;

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, inline]);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    onMarkAllRead();
  };

  const select = (item: TicketNotification) => {
    onMarkAllRead();
    if (item.ticketId) onSelect(item.ticketId);
    setOpen(false);
  };

  const label = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";

  return (
    <div ref={rootRef} className={cn("relative", inline && "min-h-0 flex-1 overflow-y-auto p-4")}>
      {!inline && (
        <button
          type="button"
          onClick={toggle}
          title={
            unread > 0 ? `${unread} new ticket move${unread === 1 ? "" : "s"}` : "Notifications"
          }
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={cn(
            "relative grid size-9 place-items-center rounded-lg text-ink-soft transition-colors hover:bg-muted hover:text-ink",
            open && "bg-muted text-ink",
          )}
        >
          <Bell className="size-[18px]" strokeWidth={1.8} />
          {unread > 0 && (
            <span
              data-notification-badge
              className="absolute -top-1 -right-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-brand px-1 text-[10.5px] font-bold text-white ring-2 ring-surface-solid"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
          {!connected && (
            <span
              className="absolute right-1.5 bottom-1.5 size-1.5 rounded-full bg-amber-400"
              aria-hidden
            />
          )}
        </button>
      )}

      {open && (
        <div
          role={inline ? "region" : "dialog"}
          aria-label="Notifications"
          className={cn(
            "overflow-hidden rounded-xl border border-line glass-pop",
            inline
              ? "mx-auto max-w-2xl"
              : "absolute top-[calc(100%+10px)] right-0 z-50 w-[350px] shadow-[0_18px_45px_-18px_rgb(0_0_0_/_0.35)] max-sm:fixed max-sm:inset-x-3 max-sm:top-auto max-sm:right-3 max-sm:bottom-[calc(78px+env(safe-area-inset-bottom))] max-sm:max-h-[min(65dvh,520px)] max-sm:w-auto max-sm:overflow-y-auto max-sm:rounded-2xl max-sm:shadow-2xl",
          )}
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <span className="text-[13px] font-semibold text-ink">Notifications</span>
            {items.length > 0 && (
              <button
                type="button"
                onClick={onClear}
                title="Clear notifications"
                className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] font-medium text-ink-faint hover:bg-muted hover:text-ink-soft"
              >
                <Trash2 className="size-3.5" strokeWidth={2} />
                Clear
              </button>
            )}
          </div>

          {items.length === 0 ? (
            <div className="px-4 py-8 text-center">
              <Bell className="mx-auto size-5 text-ink-faint" strokeWidth={1.8} />
              <p className="mt-2 text-[12.5px] font-medium text-ink-soft">Nothing moved yet</p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-faint">
                When a card changes column, it lands here.
              </p>
            </div>
          ) : (
            <ul className={cn(!inline && "max-h-[360px] overflow-y-auto")}>
              {items.map((item) => {
                const Icon = columnForState(item.to)?.icon ?? Bell;
                return (
                  <li key={item.id} className="border-b border-line last:border-b-0">
                    <button
                      type="button"
                      onClick={() => select(item)}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted"
                    >
                      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-ink-soft">
                        <Icon className="size-4" strokeWidth={2} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-[12.5px] font-medium text-ink">
                            {item.title}
                          </span>
                          {!item.read && (
                            <span className="size-1.5 shrink-0 rounded-full bg-brand" aria-hidden />
                          )}
                        </span>
                        <span className="mt-0.5 block text-[11.5px] text-ink-soft">
                          {moveHeadline(item)} · {moveDetail(item)}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-ink-faint">
                          {notificationTime(item.createdAt)}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {canPush ? (
            <div className="border-t border-line bg-sunken px-4 py-2.5">
              {iosInstallRequired && push !== "subscribed" ? (
                <p className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-ink-faint">
                  <Bell className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.2} />
                  Add to Home Screen to get alerts
                </p>
              ) : push === "subscribed" ? (
                <div className="flex items-center justify-between gap-3">
                  <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-success-ink">
                    <Check className="size-3.5" strokeWidth={2.4} />
                    Alerts are on
                  </p>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={onTestPush}
                      className="text-[11.5px] font-medium text-ink-faint hover:text-ink-soft"
                    >
                      Send test
                    </button>
                    <button
                      type="button"
                      onClick={onDisablePush}
                      className="text-[11.5px] font-medium text-ink-faint hover:text-ink-soft"
                    >
                      Turn off
                    </button>
                  </div>
                </div>
              ) : push === "denied" ? (
                <p
                  className="flex items-center gap-1.5 text-[11.5px] text-ink-faint"
                  title="Allow notifications for this app in your browser settings."
                >
                  <BellOff className="size-3.5" strokeWidth={2.2} />
                  Alerts are blocked in your browser
                </p>
              ) : pushUnavailable || push === "unsupported" ? (
                <p className="flex items-center gap-1.5 text-[11.5px] text-ink-faint">
                  <BellOff className="size-3.5" strokeWidth={2.2} />
                  Alerts are unavailable for this board
                </p>
              ) : (
                <button
                  type="button"
                  onClick={onEnablePush}
                  className="flex items-center gap-1.5 text-[11.5px] font-medium text-ink-soft hover:text-ink"
                >
                  <Bell className="size-3.5" strokeWidth={2.2} />
                  Enable alerts
                </button>
              )}
            </div>
          ) : (
            permission !== "unsupported" && (
              <div className="border-t border-line bg-sunken px-4 py-2.5">
                {permission === "granted" && (
                  <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-success-ink">
                    <Check className="size-3.5" strokeWidth={2.4} />
                    Desktop alerts on
                  </p>
                )}
                {permission === "default" && (
                  <button
                    type="button"
                    onClick={onEnable}
                    className="flex items-center gap-1.5 text-[11.5px] font-medium text-ink-soft hover:text-ink"
                  >
                    <Bell className="size-3.5" strokeWidth={2.2} />
                    Enable desktop alerts
                  </button>
                )}
                {permission === "denied" && (
                  <p
                    className="flex items-center gap-1.5 text-[11.5px] text-ink-faint"
                    title="Allow notifications for this site in your browser settings."
                  >
                    <BellOff className="size-3.5" strokeWidth={2.2} />
                    Desktop alerts are blocked in your browser
                  </p>
                )}
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}
