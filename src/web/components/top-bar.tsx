import { KanbanSquare, Sparkles, Star } from "lucide-react";

import { cn } from "../lib/utils";

export function TopBar({
  connected,
  repo,
  total,
  onPlan,
  planOpen,
}: {
  connected: boolean;
  repo: string;
  total: number;
  onPlan: () => void;
  planOpen: boolean;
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
        <button
          type="button"
          onClick={onPlan}
          aria-pressed={planOpen}
          className={cn(
            "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12.5px] font-medium",
            planOpen
              ? "bg-ink text-white"
              : "border border-line bg-surface text-ink hover:bg-[#f1f1f3]",
          )}
        >
          <Sparkles className="size-3.5" />
          Plan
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
