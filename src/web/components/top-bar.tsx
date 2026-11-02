import { KanbanSquare, Plus, Star } from "lucide-react";

import { cn } from "../lib/utils";

export function TopBar({
  connected,
  repo,
  total,
  onNewTask,
}: {
  connected: boolean;
  repo: string;
  total: number;
  onNewTask: () => void;
}) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
      <div className="flex items-center gap-2.5">
        <span className="grid size-7 place-items-center rounded-md bg-ink text-[13px] font-bold text-white">
          Z
        </span>
        <div className="flex items-center gap-1.5 text-[14px] leading-none">
          <span className="font-medium text-ink-soft">{repo}</span>
          <span className="text-ink-faint">/</span>
          <KanbanSquare className="size-4 text-ink-soft" />
          <span className="font-semibold text-ink">Board</span>
          <Star className="size-3.5 text-ink-faint" />
        </div>
      </div>

      <div className="ml-4 hidden items-center gap-1 md:flex">
        <span className="rounded-md bg-[#f1f1f3] px-2.5 py-1 text-[12.5px] font-medium text-ink">
          Board
        </span>
        <span className="rounded-md px-2.5 py-1 text-[12.5px] text-ink-faint">Timeline</span>
      </div>

      <div className="ml-auto flex items-center gap-3">
        {/*
         * Capture, not filing. It opens one field and hands the line to the
         * planner; the cards it produces still go through the drafts dialog.
         */}
        <button
          type="button"
          onClick={onNewTask}
          title="New task (n)"
          className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-[12.5px] font-medium text-ink-soft hover:border-ink-faint hover:text-ink"
        >
          <Plus className="size-3.5" />
          New task
          <kbd className="ml-0.5 rounded bg-[#f1f1f3] px-1 text-[10.5px] text-ink-faint">n</kbd>
        </button>
        <span className="text-[12.5px] text-ink-faint tabular-nums">{total} tickets</span>
        <span className="flex items-center gap-1.5 text-[12.5px] text-ink-soft">
          <span
            className={cn("size-2 rounded-full", connected ? "bg-emerald-500" : "bg-amber-400")}
            aria-hidden
          />
          {connected ? "live" : "connecting"}
        </span>
      </div>
    </header>
  );
}
