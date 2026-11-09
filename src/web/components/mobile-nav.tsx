import { Ellipsis, Home, Inbox, Tag } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import type { Page } from "../lib/pages";
import { cn } from "../lib/utils";

const ITEMS: { id: Page; label: string; icon: LucideIcon }[] = [
  { id: "home", label: "Home", icon: Home },
  { id: "inbox", label: "Inbox", icon: Inbox },
  { id: "board", label: "Tickets", icon: Tag },
  { id: "more", label: "More", icon: Ellipsis },
];

export function MobileNav({
  page,
  onNavigate,
  unread,
}: {
  page: Page;
  onNavigate: (page: Page) => void;
  unread: number;
}) {
  const moreActive = !ITEMS.some((item) => item.id === page);
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden"
    >
      <div className="mx-auto flex max-w-md items-center justify-around rounded-[26px] border border-line bg-sunken/92 p-1.5 shadow-[0_12px_36px_-10px_rgb(16_18_25_/_0.28)] backdrop-blur-xl">
        {ITEMS.map(({ id, label, icon: Icon }) => {
          const active = page === id || (id === "more" && moreActive);
          return (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(id)}
              aria-label={label}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-[20px] px-1 py-1.5 transition-colors",
                active ? "bg-brand-soft text-brand-soft-ink" : "text-ink-faint hover:text-ink-soft",
              )}
            >
              <span className="relative">
                <Icon className="size-[20px]" strokeWidth={active ? 2.4 : 1.9} />
                {id === "inbox" && unread > 0 && (
                  <span
                    data-notification-badge
                    className="absolute -top-2 -right-3 grid min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] font-bold text-white"
                  >
                    {unread > 99 ? "99+" : unread}
                  </span>
                )}
              </span>
              <span
                className={cn("text-[10px] leading-none", active ? "font-semibold" : "font-medium")}
              >
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
