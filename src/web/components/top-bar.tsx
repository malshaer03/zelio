import { Bell, CirclePlus, Search, Star } from "lucide-react";

export function TopBar({
  connected,
  repo,
  query,
  onQueryChange,
  onNewTask,
}: {
  connected: boolean;
  repo: string;
  query: string;
  onQueryChange: (query: string) => void;
  onNewTask: () => void;
}) {
  return (
    <header className="flex h-[72px] shrink-0 items-center gap-4 border-b border-line bg-surface px-6">
      <div className="flex min-w-0 shrink-0 items-center gap-2.5">
        <span className="text-[15px] font-medium text-ink-faint">{repo}</span>
        <span className="text-[15px] text-line-strong">/</span>
        <span className="truncate text-[16px] font-bold tracking-[-0.01em] text-ink">
          Main Board
        </span>
        <button
          type="button"
          title="Star this board"
          aria-label="Star this board"
          className="ml-0.5 grid size-7 shrink-0 place-items-center rounded-md text-ink-faint/80 transition-colors hover:bg-[#f4f6f8] hover:text-ink-soft"
        >
          <Star className="size-4" strokeWidth={1.8} />
        </button>
      </div>

      <span className="hidden h-6 w-px shrink-0 bg-line md:block" />

      <div
        role="tablist"
        aria-label="Board view"
        className="hidden shrink-0 items-center rounded-lg bg-[#f1f5f9] p-1 md:flex"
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

      <div className="hidden min-w-0 flex-1 justify-center px-2 sm:flex">
        <label className="relative block w-full max-w-[300px]">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ink-faint"
            strokeWidth={2}
          />
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search tasks..."
            aria-label="Search tasks"
            className="h-10 w-full rounded-lg border border-transparent bg-[#f4f6f8] pr-3 pl-10 text-[13.5px] text-ink outline-none transition-colors placeholder:text-ink-faint/90 focus:border-line-strong focus:bg-white"
          />
        </label>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-3 sm:ml-0">
        {/*
         * Capture, not filing. It opens one field and hands the line to the
         * planner; the cards it produces still go through the drafts dialog.
         */}
        <button
          type="button"
          onClick={onNewTask}
          title="New task (n)"
          className="flex h-10 items-center gap-2.5 rounded-lg bg-brand px-4 text-[14px] font-semibold text-white shadow-[0_4px_12px_-6px_rgb(80_70_228_/_0.7)] transition-colors hover:bg-brand-hover"
        >
          <CirclePlus className="size-[18px]" strokeWidth={2} />
          New Task
          <kbd className="ml-0.5 grid size-6 place-items-center rounded-md bg-white/20 text-[11px] font-semibold text-white">
            N
          </kbd>
        </button>

        <span className="hidden h-6 w-px bg-line sm:block" />

        <button
          type="button"
          title={connected ? "Board is live" : "Reconnecting to the board"}
          aria-label={connected ? "Board is live" : "Reconnecting to the board"}
          className="relative grid size-9 place-items-center rounded-lg text-ink-soft transition-colors hover:bg-[#f4f6f8] hover:text-ink"
        >
          <Bell className="size-[18px]" strokeWidth={1.8} />
          {!connected && (
            <span
              className="absolute top-2 right-2 size-1.5 rounded-full bg-amber-400"
              aria-hidden
            />
          )}
        </button>
      </div>
    </header>
  );
}
