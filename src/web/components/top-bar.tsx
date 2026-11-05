import { CirclePlus, Search, Star } from "lucide-react";

import { NotificationBell, type NotificationBellProps } from "./notification-bell";

export function TopBar({
  connected,
  onSearch,
  onNewTask,
  notifications,
}: {
  connected: boolean;
  onSearch: () => void;
  onNewTask: () => void;
  notifications: Omit<NotificationBellProps, "connected">;
}) {
  return (
    <header className="flex h-16 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:h-[72px] sm:gap-4 sm:px-6">
      <div className="flex min-w-0 shrink-0 items-center gap-2.5">
        <span className="truncate text-[18px] font-bold tracking-[-0.02em] text-ink">
          Main Board
        </span>
        <button
          type="button"
          title="Star this board"
          aria-label="Star this board"
          className="hidden size-7 shrink-0 place-items-center rounded-md text-ink-faint/80 transition-colors hover:bg-[#f4f4f4] hover:text-ink-soft sm:grid"
        >
          <Star className="size-4" strokeWidth={1.8} />
        </button>
      </div>

      <div
        role="tablist"
        aria-label="Board view"
        className="hidden shrink-0 items-center rounded-lg bg-[#f1f1f1] p-1 sm:flex"
      >
        <button
          type="button"
          role="tab"
          aria-selected="true"
          className="rounded-md bg-white px-3.5 py-1.5 text-[13px] font-semibold text-ink shadow-sm"
        >
          Board
        </button>
        <button
          type="button"
          role="tab"
          aria-selected="false"
          disabled
          title="Timeline is not built yet"
          className="rounded-md px-3.5 py-1.5 text-[13px] font-medium text-ink-soft/80"
        >
          Timeline
        </button>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-3">
        {/*
         * Search opens the ⌘K palette over the board. Keeping the shortcut in
         * one place means the projects page answers it the same way instead of
         * focusing its own field.
         */}
        <button
          type="button"
          onClick={onSearch}
          title="Search tickets (⌘K)"
          aria-label="Search tickets"
          className="grid size-10 shrink-0 place-items-center rounded-lg border border-line bg-[#f7f7f7] text-ink-soft transition-colors hover:bg-[#f1f1f3] md:flex md:h-10 md:w-auto md:gap-2 md:px-3"
        >
          <Search className="size-4 text-ink-faint" strokeWidth={2} />
          <span className="hidden md:inline">Search</span>
          <kbd className="hidden rounded border border-line bg-white px-1.5 py-0.5 font-sans text-[10px] text-ink-faint md:inline">
            ⌘K
          </kbd>
        </button>

        {/*
         * Capture, not filing. It opens one field and hands the line to the
         * planner; the cards it produces still go through the drafts dialog.
         */}
        <button
          type="button"
          onClick={onNewTask}
          title="New task (n)"
          aria-label="New task"
          className="flex h-10 items-center gap-2 rounded-lg bg-brand px-3 text-[13px] font-semibold text-white shadow-[0_4px_12px_-6px_rgb(80_70_228_/_0.7)] transition-colors hover:bg-brand-hover sm:gap-2.5 sm:px-4 sm:text-[14px]"
        >
          <CirclePlus className="size-[18px]" strokeWidth={2} />
          <span className="hidden min-[360px]:inline">New Task</span>
          <kbd className="ml-0.5 hidden size-6 place-items-center rounded-md bg-white/20 text-[11px] font-semibold text-white sm:grid">
            N
          </kbd>
        </button>

        <span className="hidden h-6 w-px bg-line sm:block" />

        <NotificationBell connected={connected} {...notifications} />
      </div>
    </header>
  );
}
