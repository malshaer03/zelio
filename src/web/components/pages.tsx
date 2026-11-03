import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Blocks,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  FolderGit2,
  GitPullRequest,
  LayoutGrid,
  List,
  Plus,
  Search,
  Smartphone,
  Star,
  Terminal,
} from "lucide-react";

import type { RepoStatus } from "../lib/api";
import type { Theme } from "../lib/use-theme";
import { cn } from "../lib/utils";

function PageShell({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className="border-b border-line bg-surface px-8 py-7">
        <div className="mx-auto max-w-5xl">
          <p className="text-[11px] font-bold tracking-[0.08em] text-ink-faint uppercase">
            {eyebrow}
          </p>
          <h1 className="mt-1.5 text-[24px] font-bold tracking-[-0.02em] text-ink">{title}</h1>
          <p className="mt-1.5 max-w-2xl text-[13.5px] leading-relaxed text-ink-soft">
            {description}
          </p>
        </div>
      </header>
      <div className="mx-auto w-full max-w-5xl flex-1 px-8 py-7">{children}</div>
    </div>
  );
}

export function ProjectsPage({
  repo,
  onOpenBoard,
}: {
  repo: RepoStatus | null;
  onOpenBoard: () => void;
}) {
  const project = repo?.name ?? "Zelio";
  const index = repo?.index;
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [starred, setStarred] = useState(false);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const matched = project.toLowerCase().includes(query.trim().toLowerCase());
  const indexed = index ? `${index.file_count.toLocaleString()} files indexed` : "Not indexed yet";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl px-8 py-10">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-[32px] font-semibold tracking-[-0.03em] text-ink">Projects</h1>

          <div className="flex items-center gap-2">
            <label className="relative block w-[250px]">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint"
                strokeWidth={2}
              />
              <input
                ref={search}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search projects..."
                aria-label="Search projects"
                className="h-10 w-full rounded-lg border border-line bg-field pr-14 pl-9 text-[13px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-line-strong"
              />
              <kbd className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 rounded border border-line bg-subtle px-1.5 py-0.5 font-sans text-[10px] text-ink-faint">
                ⌘K
              </kbd>
            </label>

            <button
              type="button"
              disabled
              title="Creating projects is coming soon"
              className="flex h-10 cursor-not-allowed items-center gap-1.5 rounded-lg bg-brand px-4 text-[13px] font-semibold text-white opacity-50"
            >
              <Plus className="size-4" strokeWidth={2} />
              New
            </button>
          </div>
        </div>

        <div className="mt-9 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[12.5px] text-ink-faint">
            <LayoutGrid className="size-4" strokeWidth={1.8} />
            <span className="tabular-nums">
              {matched ? 1 : 0} Project{matched ? "" : "s"}
            </span>
            <span className="h-4 w-px bg-line" />
            <span>Sort By: Recent activity</span>
            <ChevronDown className="size-3.5" strokeWidth={1.8} />
          </div>

          <div className="flex items-center gap-0.5 rounded-lg border border-line bg-field p-0.5">
            <button
              type="button"
              aria-label="Grid view"
              aria-pressed={view === "grid"}
              onClick={() => setView("grid")}
              className={`grid size-8 place-items-center rounded-md transition-colors ${
                view === "grid" ? "bg-subtle text-ink" : "text-ink-faint hover:text-ink"
              }`}
            >
              <LayoutGrid className="size-4" strokeWidth={1.8} />
            </button>
            <button
              type="button"
              aria-label="List view"
              aria-pressed={view === "list"}
              onClick={() => setView("list")}
              className={`grid size-8 place-items-center rounded-md transition-colors ${
                view === "list" ? "bg-subtle text-ink" : "text-ink-faint hover:text-ink"
              }`}
            >
              <List className="size-4" strokeWidth={1.8} />
            </button>
          </div>
        </div>

        {!matched ? (
          <div className="mt-8 flex min-h-[220px] flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-inset p-8 text-center">
            <Search className="size-5 text-ink-faint" strokeWidth={1.8} />
            <p className="mt-3 text-[13.5px] font-medium text-ink">
              No projects match “{query.trim()}”
            </p>
            <button
              type="button"
              onClick={() => setQuery("")}
              className="mt-2 text-[12.5px] font-medium text-ink-soft underline decoration-line-strong underline-offset-2 hover:text-ink"
            >
              Clear search
            </button>
          </div>
        ) : view === "grid" ? (
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <article
              role="button"
              tabIndex={0}
              aria-label={`Open ${project} board`}
              onClick={onOpenBoard}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                onOpenBoard();
              }}
              className="group flex cursor-pointer flex-col rounded-xl border border-line bg-surface p-4 transition-shadow hover:shadow-[0_6px_18px_-12px_rgb(0_0_0_/_0.25)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0 truncate text-left text-[15px] font-semibold text-ink group-hover:underline">
                  {project}
                </span>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    setStarred((current) => !current);
                  }}
                  aria-pressed={starred}
                  aria-label={starred ? "Unstar project" : "Star project"}
                  title={starred ? "Unstar project" : "Star project"}
                  className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-ink-faint transition-colors hover:bg-subtle hover:text-ink-soft"
                >
                  <Star
                    className={`size-4 ${starred ? "fill-amber-400 text-amber-500" : ""}`}
                    strokeWidth={1.8}
                  />
                </button>
              </div>

              <div
                className="mt-4 flex h-[190px] items-center justify-center rounded-lg border border-line bg-inset"
                aria-hidden
                style={{
                  backgroundImage:
                    "radial-gradient(circle, var(--color-line-strong) 1px, transparent 1.1px)",
                  backgroundSize: "14px 14px",
                }}
              >
                <span className="grid size-12 place-items-center rounded-xl border border-line bg-field text-ink shadow-sm">
                  <FolderGit2 className="size-5" strokeWidth={1.8} />
                </span>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-faint">
                <span className="flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-emerald-500" />
                  Local
                </span>
                <span>·</span>
                <span>{indexed}</span>
                {index?.head && (
                  <>
                    <span>·</span>
                    <span className="font-mono">{index.head.slice(0, 7)}</span>
                  </>
                )}
              </div>
            </article>

            <div className="flex min-h-[280px] flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-inset p-6 text-center">
              <span className="grid size-10 place-items-center rounded-xl bg-surface text-ink-faint shadow-sm">
                <Plus className="size-5" strokeWidth={1.8} />
              </span>
              <p className="mt-3 text-[13.5px] font-medium text-ink">New project</p>
              <p className="mt-1 max-w-[220px] text-[12px] leading-relaxed text-ink-faint">
                Connecting a repository is coming next.
              </p>
            </div>
          </div>
        ) : (
          <div className="mt-5 overflow-hidden rounded-xl border border-line bg-surface">
            <button
              type="button"
              onClick={onOpenBoard}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-subtle"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-ink">
                <FolderGit2 className="size-4" strokeWidth={1.8} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-semibold text-ink">
                  {project}
                </span>
                <span className="mt-0.5 block truncate text-[11.5px] text-ink-faint">
                  {indexed}
                  {index?.head ? ` · ${index.head.slice(0, 7)}` : ""}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-ink-faint">
                <span className="size-1.5 rounded-full bg-emerald-500" />
                Local
              </span>
            </button>
            <div className="flex items-center gap-2 border-t border-line px-4 py-3 text-[12px] text-ink-faint">
              <Plus className="size-4" strokeWidth={1.8} />
              New project
              <span className="text-line-strong">·</span>
              <span>coming soon</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function InsightsPage() {
  return (
    <PageShell
      eyebrow="Insights"
      title="How the crew is doing"
      description="Planner latency, run outcomes, failures, and retries — measured from this board, not estimated."
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Planner p50", "Median turn"],
          ["Planner p90", "Slow turn"],
          ["Runs", "Recent tickets"],
          ["Failures", "Retries included"],
        ].map(([label, hint]) => (
          <div key={label} className="rounded-2xl border border-line bg-surface p-4">
            <p className="text-[11px] font-medium text-ink-faint">{label}</p>
            <p className="mt-2 text-[24px] font-semibold tracking-[-0.02em] text-ink tabular-nums">
              —
            </p>
            <p className="mt-1 text-[11.5px] text-ink-faint">{hint}</p>
          </div>
        ))}
      </div>

      <div className="mt-6 flex min-h-[280px] flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-inset p-8 text-center">
        <span className="grid size-11 place-items-center rounded-xl bg-surface text-ink-faint shadow-sm">
          <ChartNoAxesColumnIncreasing className="size-5" strokeWidth={1.8} />
        </span>
        <p className="mt-3 text-[14px] font-medium text-ink">No measurements yet</p>
        <p className="mt-1 max-w-[360px] text-[12.5px] leading-relaxed text-ink-faint">
          Run a few planner turns and tickets. Durations, failure counts, and retries will appear
          here once there is something honest to show.
        </p>
      </div>
    </PageShell>
  );
}

export function IntegrationsPage() {
  return (
    <PageShell
      eyebrow="Integrations"
      title="Connect the outside"
      description="The tools Zelio uses to watch pull requests, run agents, and reach you when you are away."
    >
      <div className="grid gap-4 md:grid-cols-2">
        {[
          {
            name: "GitHub",
            icon: GitPullRequest,
            status: "Via gh CLI",
            copy: "Watch pull requests and close the ticket when its branch merges or is closed.",
          },
          {
            name: "Agent harness",
            icon: Terminal,
            status: "pi",
            copy: "The local process that runs a coding agent inside each ticket worktree.",
          },
          {
            name: "Phone relay",
            icon: Smartphone,
            status: "Planned",
            copy: "Read the board, answer a decision, and verify a blocker from your phone.",
          },
          {
            name: "More connectors",
            icon: Blocks,
            status: "Planned",
            copy: "A place for issue trackers, chat bridges, and whatever earns its keep.",
          },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <article key={item.name} className="rounded-2xl border border-line bg-surface p-5">
              <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-subtle text-ink-soft">
                  <Icon className="size-5" strokeWidth={1.8} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px] font-semibold text-ink">{item.name}</h2>
                    <span className="rounded-full bg-subtle px-2 py-0.5 text-[10px] font-semibold text-ink-soft">
                      {item.status}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">{item.copy}</p>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </PageShell>
  );
}

export function ProfilePage() {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <PageShell
      eyebrow="Profile"
      title="Local profile"
      description="How you appear on this board and which defaults new runs inherit."
    >
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="rounded-2xl border border-line bg-surface p-6">
          <div className="flex items-center gap-4">
            <span className="grid size-14 place-items-center rounded-2xl bg-brand-soft text-[22px] font-bold text-brand-ink">
              Z
            </span>
            <div>
              <p className="text-[15px] font-semibold text-ink">You</p>
              <p className="mt-0.5 text-[12.5px] text-ink-faint">Local board owner</p>
            </div>
          </div>

          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <ReadOnlyField label="Display name" value="You" />
            <ReadOnlyField label="Time zone" value={timeZone} />
            <ReadOnlyField label="Default agent profile" value="developer" />
            <ReadOnlyField label="Board" value="Main Board" />
          </div>

          <p className="mt-6 rounded-lg bg-inset px-3 py-2.5 text-[12px] leading-relaxed text-ink-faint">
            Editing is not wired to a profile store yet. This page is the shell for it.
          </p>
        </div>

        <div className="rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[13px] font-semibold text-ink">Agent defaults</h2>
          <dl className="mt-4 space-y-3">
            {[
              ["Harness", "pi"],
              ["Concurrent runs", "2"],
              ["Retries", "Once"],
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-3">
                <dt className="text-[12.5px] text-ink-soft">{label}</dt>
                <dd className="text-[12.5px] font-medium text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </PageShell>
  );
}

export interface SettingsPageProps {
  /** Supplied by App so the whole board shares one live theme. */
  theme?: Theme;
  onThemeChange?: (theme: Theme) => void;
}

export function SettingsPage({
  theme = "light",
  onThemeChange = () => undefined,
}: SettingsPageProps) {
  return (
    <PageShell
      eyebrow="Settings"
      title="Board settings"
      description="The theme, notifications, run limits, and the one destructive action that needs a terminal."
    >
      <section
        data-theme={theme}
        className="rounded-2xl border border-line bg-surface p-5"
        aria-labelledby="appearance-title"
      >
        <h2 id="appearance-title" className="text-[14px] font-semibold text-ink">
          Appearance
        </h2>
        <p className="mt-1 text-[12.5px] text-ink-soft">
          Light or dark, across the board, the ticket drawer, and every panel.
        </p>
        <ThemeSwitch theme={theme} onChange={onThemeChange} />
      </section>

      <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] text-amber-800">
        The notification and agent-run controls below are a preview. Changes there are local to this
        page and are not persisted yet.
      </div>

      <div className="mt-4 space-y-4">
        <section className="rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[14px] font-semibold text-ink">Notifications</h2>
          <p className="mt-1 text-[12.5px] text-ink-soft">
            Only the moments that need a person should reach you.
          </p>
          <div className="mt-4 divide-y divide-line">
            <ToggleRow
              label="Needs you"
              description="A blocker or a decision is waiting on an answer."
              defaultOn
            />
            <ToggleRow
              label="Review ready"
              description="An agent finished and its diff is ready to read."
              defaultOn
            />
            <ToggleRow label="Failures" description="A run ended without moving its ticket." />
          </div>
        </section>

        <section className="rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[14px] font-semibold text-ink">Agent runs</h2>
          <dl className="mt-4 divide-y divide-line">
            {[
              ["Harness", "pi"],
              ["Concurrent runs", "2"],
              ["Retry a stalled run", "Once, in the same worktree"],
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-4 py-2.5">
                <dt className="text-[12.5px] text-ink-soft">{label}</dt>
                <dd className="text-[12.5px] font-medium text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="rounded-2xl border border-red-200 bg-red-50/40 p-5">
          <h2 className="text-[14px] font-semibold text-red-800">Danger zone</h2>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[12.5px] font-medium text-ink">Reset this board</p>
              <p className="mt-0.5 text-[12px] text-ink-soft">
                Deletes every ticket, comment, run, and conversation. The token survives.
              </p>
            </div>
            <button
              type="button"
              disabled
              title="Use `zelio reset` in the terminal"
              className="cursor-not-allowed rounded-lg border border-red-200 bg-field px-3 py-1.5 text-[12.5px] font-medium text-red-700 opacity-60"
            >
              Reset board
            </button>
          </div>
        </section>
      </div>
    </PageShell>
  );
}

function ReadOnlyField({ label, value }: { label: string; value: string }) {
  return (
    <label className="block">
      <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
        {label}
      </span>
      <input
        readOnly
        value={value}
        className="mt-1 w-full rounded-lg border border-line bg-inset px-3 py-2 text-[12.5px] text-ink outline-none"
      />
    </label>
  );
}

/**
 * The theme setting is a real persisted choice, so it is a real checkbox: Tab
 * reaches it, Space toggles it natively, and Enter does the same through the
 * key handler. The label is the words "Dark theme", not a tooltip.
 */
export function ThemeSwitch({
  theme,
  onChange,
}: {
  theme: Theme;
  onChange: (theme: Theme) => void;
}) {
  const dark = theme === "dark";
  const toggle = () => onChange(dark ? "light" : "dark");

  return (
    <label className="mt-4 flex cursor-pointer items-center justify-between gap-4">
      <span className="min-w-0">
        <span className="block text-[12.5px] font-medium text-ink">Dark theme</span>
        <span className="mt-0.5 block text-[11.5px] leading-snug text-ink-faint">
          Remembered after reloads and restarts.
        </span>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label="Dark theme"
        aria-checked={dark}
        checked={dark}
        onChange={(event) => onChange(event.target.checked ? "dark" : "light")}
        onKeyDown={(event) => {
          // Native checkboxes toggle on Space; Enter is expected just as often.
          if (event.key !== "Enter") return;
          event.preventDefault();
          toggle();
        }}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className={cn(
          "relative h-6 w-10 shrink-0 rounded-full transition-colors",
          "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand",
          dark ? "bg-brand" : "bg-line-strong",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 size-5 rounded-full bg-canvas shadow-sm transition-transform",
            dark && "translate-x-4",
          )}
        />
      </span>
    </label>
  );
}

function ToggleRow({
  label,
  description,
  defaultOn = false,
}: {
  label: string;
  description: string;
  defaultOn?: boolean;
}) {
  const [on, setOn] = useState(defaultOn);
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-[12.5px] font-medium text-ink">{label}</p>
        <p className="mt-0.5 text-[11.5px] leading-snug text-ink-faint">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        onClick={() => setOn((current) => !current)}
        className={cn(
          "relative h-6 w-10 shrink-0 rounded-full transition-colors",
          on ? "bg-action" : "bg-line-strong",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 size-5 rounded-full bg-field shadow-sm transition-transform",
            on && "translate-x-4",
          )}
        />
      </button>
    </div>
  );
}
