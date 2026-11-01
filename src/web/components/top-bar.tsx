import { KanbanSquare, Moon, Star, Sun } from "lucide-react";

import type { Theme } from "../lib/use-theme";
import { cn } from "../lib/utils";

export function TopBar({
  connected,
  repo,
  total,
  theme,
  onToggleTheme,
}: {
  connected: boolean;
  repo: string;
  total: number;
  theme: Theme;
  onToggleTheme: () => void;
}) {
  const dark = theme === "dark";
  const next = dark ? "light" : "dark";

  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
      <div className="flex items-center gap-2.5">
        <span className="grid size-7 place-items-center rounded-md bg-ink text-[13px] font-bold text-canvas">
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
        <span className="rounded-md bg-subtle px-2.5 py-1 text-[12.5px] font-medium text-ink">
          Board
        </span>
        <span className="rounded-md px-2.5 py-1 text-[12.5px] text-ink-faint">Timeline</span>
      </div>

      <div className="ml-auto flex items-center gap-3">
        <span className="text-[12.5px] text-ink-faint tabular-nums">{total} tickets</span>
        <span className="flex items-center gap-1.5 text-[12.5px] text-ink-soft">
          <span
            className={cn("size-2 rounded-full", connected ? "bg-emerald-500" : "bg-amber-400")}
            aria-hidden
          />
          {connected ? "live" : "connecting"}
        </span>

        {/*
         * Light is the default, so the glyph shows what a click gives you: a
         * moon while the board is light, a sun while it is dark. The label says
         * the same thing in words for anyone who cannot see the glyph.
         */}
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={`Switch to ${next} theme`}
          aria-pressed={dark}
          title={`Switch to ${next} theme`}
          data-theme-toggle={theme}
          className="grid size-7 place-items-center rounded-md text-ink-soft transition-colors hover:bg-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
        >
          {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>
      </div>
    </header>
  );
}
