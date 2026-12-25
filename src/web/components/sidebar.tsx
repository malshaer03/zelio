import {
  ChartNoAxesColumnIncreasing,
  FolderGit2,
  LayoutDashboard,
  MessagesSquare,
  NotebookPen,
  Server,
  Settings,
  Smartphone,
  Sparkles,
  UserRound,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import type { Page } from "../lib/pages";
import { cn } from "../lib/utils";
import { ProfileAvatar } from "./profile-avatar";

export const NAV: { id: Page; label: string; icon: LucideIcon }[] = [
  { id: "board", label: "Board", icon: LayoutDashboard },
  { id: "chat", label: "Chat", icon: MessagesSquare },
  { id: "projects", label: "Repos", icon: FolderGit2 },
  { id: "workflows", label: "Workflows", icon: NotebookPen },
  { id: "insights", label: "Insights", icon: ChartNoAxesColumnIncreasing },
  { id: "integrations", label: "Providers", icon: Server },
  { id: "skills", label: "Skills", icon: Sparkles },
  { id: "profile", label: "Profile", icon: UserRound },
  { id: "settings", label: "Settings", icon: Settings },
];

/**
 * The pages a person can reach. Profile is the Zelio Cloud account, and the
 * board runs without one, so a signed-out board has no Profile anywhere.
 */
export function navFor(signedIn: boolean): typeof NAV {
  return signedIn ? NAV : NAV.filter((item) => item.id !== "profile");
}

export function Sidebar({
  page,
  onNavigate,
  connected,
  avatarUrl,
  signedIn = false,
  compact = false,
  onPairPhone,
}: {
  page: Page;
  onNavigate: (page: Page) => void;
  connected: boolean;
  /** The account's picture; absent or broken shows the "Z" letter. */
  avatarUrl?: string | null;
  /** Signed in to Zelio Cloud. Signed out, there is no Profile to open. */
  signedIn?: boolean;
  /** A phone gets the board, not the Mac's settings rail. */
  compact?: boolean;
  /** Absent on a phone: pairing is a Mac action. */
  onPairPhone?: () => void;
}) {
  const items = compact ? NAV.filter((item) => item.id === "board") : navFor(signedIn);
  return (
    <aside className="sidebar h-full w-16 shrink-0 border-r border-line bg-surface">
      <div className="flex h-full flex-col items-center py-4">
        <button
          type="button"
          onClick={() => onNavigate("board")}
          aria-label="Zelio home"
          className="grid size-10 place-items-center rounded-xl text-ink transition-colors hover:bg-muted"
        >
          <img src="/icons/icon-192.png" alt="Zelio" className="size-7 rounded-[7px]" />
        </button>

        <nav className="mt-8 flex flex-col items-center gap-1">
          {items.map((item) => (
            <RailButton
              key={item.id}
              label={item.label}
              icon={item.icon}
              active={page === item.id}
              onClick={() => onNavigate(item.id)}
            />
          ))}
        </nav>

        <div className="mt-auto flex flex-col items-center gap-2">
          {onPairPhone ? (
            <RailButton label="Pair phone" icon={Smartphone} active={false} onClick={onPairPhone} />
          ) : null}
          {compact ? null : !signedIn ? (
            <span
              className={cn("size-2.5 rounded-full", connected ? "bg-emerald-500" : "bg-amber-400")}
              title={connected ? "Board is live" : "Reconnecting to the board"}
              data-board-status
            />
          ) : (
            <button
              type="button"
              onClick={() => onNavigate("profile")}
              aria-label="Profile"
              aria-current={page === "profile" ? "page" : undefined}
              className="group relative grid size-9 place-items-center rounded-full"
            >
              <ProfileAvatar avatarUrl={avatarUrl} className="size-9 rounded-full text-[12px]" />
              <span
                className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-white",
                  connected ? "bg-emerald-500" : "bg-amber-400",
                )}
                title={connected ? "Board is live" : "Reconnecting to the board"}
              />
              <span className="pointer-events-none absolute top-1/2 left-[calc(100%+12px)] z-50 hidden -translate-y-1/2 rounded-lg bg-ink px-2.5 py-1.5 text-[11.5px] font-medium whitespace-nowrap text-on-ink shadow-lg group-hover:block">
                Profile
              </span>
            </button>
          )}
        </div>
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
        active ? "bg-picked text-ink" : "text-ink-faint hover:bg-muted hover:text-ink-soft",
      )}
    >
      <Icon className="size-[19px]" strokeWidth={1.8} />
      <span className="pointer-events-none absolute top-1/2 left-[calc(100%+12px)] z-50 hidden -translate-y-1/2 rounded-lg bg-ink px-2.5 py-1.5 text-[11.5px] font-medium whitespace-nowrap text-on-ink shadow-lg group-hover:block">
        {label}
      </span>
    </button>
  );
}
