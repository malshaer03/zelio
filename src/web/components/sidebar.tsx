import {
  Blocks,
  Box,
  ChartNoAxesColumnIncreasing,
  LayoutDashboard,
  LayoutGrid,
  Settings,
  UserRound,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import type { Page } from "../lib/pages";
import { cn } from "../lib/utils";

const NAV: { id: Page; label: string; icon: LucideIcon }[] = [
  { id: "projects", label: "Projects", icon: LayoutGrid },
  { id: "board", label: "Board", icon: LayoutDashboard },
  { id: "insights", label: "Insights", icon: ChartNoAxesColumnIncreasing },
  { id: "integrations", label: "Integrations", icon: Blocks },
  { id: "profile", label: "Profile", icon: UserRound },
  { id: "settings", label: "Settings", icon: Settings },
];

export function Sidebar({
  page,
  onNavigate,
  connected,
}: {
  page: Page;
  onNavigate: (page: Page) => void;
  connected: boolean;
}) {
  return (
    <aside className="h-full w-16 shrink-0 border-r border-line bg-surface">
      <div className="flex h-full flex-col items-center py-4">
        <button
          type="button"
          onClick={() => onNavigate("board")}
          aria-label="Zelio home"
          className="grid size-10 place-items-center rounded-xl text-ink transition-colors hover:bg-subtle"
        >
          <Box className="size-7" strokeWidth={2.2} />
        </button>

        <nav className="mt-8 flex flex-col items-center gap-1">
          {NAV.map((item) => (
            <RailButton
              key={item.id}
              label={item.label}
              icon={item.icon}
              active={page === item.id}
              onClick={() => onNavigate(item.id)}
            />
          ))}
        </nav>

        <button
          type="button"
          onClick={() => onNavigate("profile")}
          aria-label="Profile"
          aria-current={page === "profile" ? "page" : undefined}
          className="group relative mt-auto grid size-9 place-items-center rounded-full bg-brand-soft text-[12px] font-bold text-brand-ink"
        >
          Z
          <span
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface",
              connected ? "bg-emerald-500" : "bg-amber-400",
            )}
            title={connected ? "Board is live" : "Reconnecting to the board"}
          />
          <span className="pointer-events-none absolute top-1/2 left-[calc(100%+12px)] z-50 hidden -translate-y-1/2 rounded-lg bg-action px-2.5 py-1.5 text-[11.5px] font-medium whitespace-nowrap text-action-ink shadow-lg group-hover:block">
            Profile
          </span>
        </button>
      </div>
    </aside>
  );
}

function RailButton({
  label,
  icon: Icon,
  active,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative grid size-10 place-items-center rounded-xl transition-colors",
        active ? "bg-subtle text-ink" : "text-ink-faint hover:bg-subtle hover:text-ink-soft",
      )}
    >
      <Icon className="size-[19px]" strokeWidth={1.8} />
      <span className="pointer-events-none absolute top-1/2 left-[calc(100%+12px)] z-50 hidden -translate-y-1/2 rounded-lg bg-action px-2.5 py-1.5 text-[11.5px] font-medium whitespace-nowrap text-action-ink shadow-lg group-hover:block">
        {label}
      </span>
    </button>
  );
}
