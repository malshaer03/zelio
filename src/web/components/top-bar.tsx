import { CirclePlus, FolderGit2, Search } from "lucide-react";

import { NotificationBell, type NotificationBellProps } from "./notification-bell";

export function TopBar({
  connected,
  repoName,
  onSearch,
  onNewTask,
  notifications,
}: {
  connected: boolean;
  /** The git repo this board was opened from; the phone has no separate title. */
  repoName: string;
  onSearch: () => void;
  onNewTask: () => void;
  notifications: Omit<NotificationBellProps, "connected">;
}) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:h-[72px] sm:gap-4 sm:px-6">
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
        <FolderGit2 className="size-4 shrink-0 text-ink-faint sm:size-[18px]" strokeWidth={1.9} />
        <span
          title={repoName}
          className="truncate text-[16px] font-bold tracking-[-0.02em] text-ink sm:text-[18px]"
        >
          {repoName}
        </span>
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

      <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-3">
        <button
          type="button"
          onClick={onSearch}
          title="Search tickets (⌘K)"
          aria-label="Search tickets"
          className="hidden h-10 items-center gap-2 rounded-lg border border-line bg-[#f7f7f7] px-3 text-[13px] text-ink-soft transition-colors hover:bg-[#f1f1f3] md:flex"
        >
          <Search className="size-4 text-ink-faint" strokeWidth={2} />
          Search
          <kbd className="rounded border border-line bg-white px-1.5 py-0.5 font-sans text-[10px] text-ink-faint">
            ⌘K
          </kbd>
        </button>

        <button
          type="button"
          onClick={onNewTask}
          title="New task (n)"
          aria-label="New task"
          className="flex h-9 items-center justify-center gap-2 rounded-lg bg-brand px-3 text-[14px] font-semibold text-white shadow-[0_4px_12px_-6px_rgb(80_70_228_/_0.7)] transition-colors hover:bg-brand-hover sm:h-10 sm:gap-2.5 sm:px-4"
        >
          <CirclePlus className="size-[18px]" strokeWidth={2} />
          <span className="hidden sm:inline">New Task</span>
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
