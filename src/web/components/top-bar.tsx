import { CirclePlus, FolderGit2, Search } from "lucide-react";

import { ALL_REPOS } from "../lib/repos";
import { DraftDot } from "./draft-dot";
import { NotificationBell, type NotificationBellProps } from "./notification-bell";

/** Which repo the board shows. Rendered only when the board has added repos. */
export interface RepoFilterProps {
  value: string;
  home: string;
  added: string[];
  onChange: (value: string) => void;
}

export function TopBar({
  connected,
  repoName,
  repoFilter,
  onSearch,
  onNewTask,
  draftWaiting = false,
  notifications,
  view,
  onView,
}: {
  connected: boolean;
  /** The git repo this board was opened from; the phone has no separate title. */
  repoName: string;
  repoFilter?: RepoFilterProps;
  onSearch: () => void;
  onNewTask: () => void;
  /** A hidden new-task dialog is waiting behind the button. */
  draftWaiting?: boolean;
  notifications: Omit<NotificationBellProps, "connected">;
  /** Board ⇄ Chat segmented control; rendered only when the host wires it. */
  view?: "board" | "chat";
  onView?: (next: "board" | "chat") => void;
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

      {repoFilter && repoFilter.added.length > 0 && (
        <>
          <label className="sr-only" htmlFor="repo-filter">
            Show repository
          </label>
          <select
            id="repo-filter"
            value={repoFilter.value}
            onChange={(event) => repoFilter.onChange(event.target.value)}
            className="h-9 max-w-[150px] shrink-0 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-ink sm:h-10 sm:max-w-[200px]"
          >
            <option value={ALL_REPOS}>All repos</option>
            <option value={repoFilter.home}>{repoFilter.home}</option>
            {repoFilter.added.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </>
      )}

      {view && onView && (
        <div
          role="group"
          aria-label="View"
          className="flex shrink-0 items-center gap-0.5 rounded-lg border border-line bg-muted p-0.5"
        >
          {(["board", "chat"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={view === mode}
              aria-label={`${mode === "board" ? "Board" : "Chat"} view`}
              onClick={() => onView(mode)}
              className={`rounded-md px-2.5 py-1 text-[12px] font-semibold capitalize transition-colors ${
                view === mode ? "bg-surface text-ink shadow-sm" : "text-ink-faint hover:text-ink"
              }`}
            >
              {mode === "board" ? "Board" : "Chat"}
            </button>
          ))}
        </div>
      )}

      <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-3">
        <button
          type="button"
          onClick={onSearch}
          title="Search tickets (⌘K)"
          aria-label="Search tickets"
          className="hidden h-10 items-center gap-2 rounded-lg border border-line bg-muted px-3 text-[13px] text-ink-soft transition-colors hover:bg-picked md:flex"
        >
          <Search className="size-4 text-ink-faint" strokeWidth={2} />
          Search
          <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-sans text-[10px] text-ink-faint">
            ⌘K
          </kbd>
        </button>

        <button
          type="button"
          onClick={onNewTask}
          title="New task (n)"
          aria-label={draftWaiting ? "New task, draft waiting" : "New task"}
          className="relative flex h-9 items-center justify-center gap-2 rounded-lg bg-brand px-3 text-[14px] font-semibold text-white shadow-[0_4px_12px_-6px_rgb(80_70_228_/_0.7)] transition-colors hover:bg-brand-hover sm:h-10 sm:gap-2.5 sm:px-4"
        >
          <CirclePlus className="size-[18px]" strokeWidth={2} />
          <span className="hidden sm:inline">New Task</span>
          <kbd className="ml-0.5 hidden size-6 place-items-center rounded-md bg-white/20 text-[11px] font-semibold text-white sm:grid">
            N
          </kbd>
          {draftWaiting && (
            <DraftDot className="absolute -top-1 -right-1 ring-2 ring-surface-solid" />
          )}
        </button>

        <span className="hidden h-6 w-px bg-line sm:block" />

        <span className="hidden md:block">
          <NotificationBell connected={connected} {...notifications} />
        </span>
      </div>
    </header>
  );
}
