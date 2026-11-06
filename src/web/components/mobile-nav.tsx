import {
  Bot,
  ChartNoAxesColumnIncreasing,
  LayoutDashboard,
  NotebookPen,
  Search,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import type { Page } from "../lib/pages";
import { cn } from "../lib/utils";

interface NavItem {
  id: Page;
  label: string;
  icon: LucideIcon;
}

/** The phone's five doors, in the order the App Store puts them. */
const ITEMS: readonly NavItem[] = [
  { id: "board", label: "Board", icon: LayoutDashboard },
  { id: "workflows", label: "Workflows", icon: NotebookPen },
  { id: "insights", label: "Insights", icon: ChartNoAxesColumnIncreasing },
  { id: "agents", label: "Agents", icon: Bot },
];

export function MobileNav({
  page,
  onNavigate,
  onSearch,
}: {
  page: Page;
  onNavigate: (page: Page) => void;
  onSearch: () => void;
}) {
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden"
    >
      <div className="mx-auto flex max-w-md items-center justify-around rounded-[26px] border border-line bg-sunken/92 p-1.5 shadow-[0_12px_36px_-10px_rgb(16_18_25_/_0.28)] backdrop-blur-xl">
        {ITEMS.map((item) => (
          <MobileTab
            key={item.id}
            label={item.label}
            icon={item.icon}
            active={page === item.id}
            onClick={() => onNavigate(item.id)}
          />
        ))}
        <MobileTab label="Search" icon={Search} active={false} onClick={onSearch} />
      </div>
    </nav>
  );
}

function MobileTab({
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
        "flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-[20px] px-1 py-1.5 transition-colors",
        active ? "bg-surface text-brand-soft-ink shadow-sm" : "text-ink-faint hover:text-ink-soft",
      )}
    >
      <Icon className="size-[20px]" strokeWidth={active ? 2.4 : 1.9} />
      <span className={cn("text-[10px] leading-none", active ? "font-semibold" : "font-medium")}>
        {label}
      </span>
    </button>
  );
}
