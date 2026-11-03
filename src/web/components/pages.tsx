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

import type { AgentProfile, RepoStatus, Skill, createApi } from "../lib/api";
import { THINKING_LEVELS } from "../../run/thinking.js";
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
                className="h-10 w-full rounded-lg border border-line bg-white pr-14 pl-9 text-[13px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-line-strong"
              />
              <kbd className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 rounded border border-line bg-[#f7f7f7] px-1.5 py-0.5 font-sans text-[10px] text-ink-faint">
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

          <div className="flex items-center gap-0.5 rounded-lg border border-line bg-white p-0.5">
            <button
              type="button"
              aria-label="Grid view"
              aria-pressed={view === "grid"}
              onClick={() => setView("grid")}
              className={`grid size-8 place-items-center rounded-md transition-colors ${
                view === "grid" ? "bg-[#f1f1f1] text-ink" : "text-ink-faint hover:text-ink"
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
                view === "list" ? "bg-[#f1f1f1] text-ink" : "text-ink-faint hover:text-ink"
              }`}
            >
              <List className="size-4" strokeWidth={1.8} />
            </button>
          </div>
        </div>

        {!matched ? (
          <div className="mt-8 flex min-h-[220px] flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-white/50 p-8 text-center">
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
                  className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-ink-faint transition-colors hover:bg-[#f5f5f5] hover:text-ink-soft"
                >
                  <Star
                    className={`size-4 ${starred ? "fill-amber-400 text-amber-500" : ""}`}
                    strokeWidth={1.8}
                  />
                </button>
              </div>

              <div
                className="mt-4 flex h-[190px] items-center justify-center rounded-lg border border-line bg-[#fafafa]"
                aria-hidden
                style={{
                  backgroundImage: "radial-gradient(circle, #dcdcdc 1px, transparent 1.1px)",
                  backgroundSize: "14px 14px",
                }}
              >
                <span className="grid size-12 place-items-center rounded-xl border border-line bg-white text-ink shadow-sm">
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

            <div className="flex min-h-[280px] flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-white/50 p-6 text-center">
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
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#fafafa]"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[#f5f0ff] text-[#6747f3]">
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

      <div className="mt-6 flex min-h-[280px] flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-white/50 p-8 text-center">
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
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#f5f5f5] text-ink-soft">
                  <Icon className="size-5" strokeWidth={1.8} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px] font-semibold text-ink">{item.name}</h2>
                    <span className="rounded-full bg-[#f5f5f5] px-2 py-0.5 text-[10px] font-semibold text-ink-soft">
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
            <span className="grid size-14 place-items-center rounded-2xl bg-[#f5f0ff] text-[22px] font-bold text-[#6747f3]">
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

          <p className="mt-6 rounded-lg bg-[#fafafa] px-3 py-2.5 text-[12px] leading-relaxed text-ink-faint">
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

/**
 * One profile's form. The model field is always free text: discovery only adds
 * a datalist. A harness that is missing or broken must not stop a person from
 * typing the model and saving it.
 */
function AgentCard({
  api,
  profile,
  skills,
  onSaved,
}: {
  api: ReturnType<typeof createApi>;
  profile: AgentProfile;
  skills: Skill[];
  onSaved: (profile: AgentProfile) => void;
}) {
  const [draft, setDraft] = useState({
    model: profile.model,
    harness: profile.harness,
    thinking: profile.thinking,
    extraPrompt: profile.extraPrompt,
    skills: profile.skills,
  });
  const [models, setModels] = useState<string[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const listId = `agent-models-${profile.name}`;

  // Discovery is a hint, so a pause in typing is enough. A failed lookup leaves
  // the field editable and says why the list is empty.
  useEffect(() => {
    let live = true;
    setDiscovering(true);
    const timer = window.setTimeout(() => {
      api
        .agentModels(draft.harness)
        .then((result) => {
          if (!live) return;
          setModels(result.models);
          setModelError(result.error);
          setDiscovering(false);
        })
        .catch((cause: unknown) => {
          if (!live) return;
          setModels([]);
          setModelError(cause instanceof Error ? cause.message : "the harness did not answer");
          setDiscovering(false);
        });
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [api, draft.harness]);

  const save = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const saved = await api.updateProfile(profile.name, draft);
      setDraft({
        model: saved.model,
        harness: saved.harness,
        thinking: saved.thinking,
        extraPrompt: saved.extraPrompt,
        skills: saved.skills,
      });
      onSaved(saved);
      setStatus("Saved");
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : "Could not save this profile");
    } finally {
      setSaving(false);
    }
  };

  return (
    <article className="flex min-w-0 flex-col rounded-2xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[14px] font-semibold text-ink">{profile.name}</h2>
          <span className="rounded-full bg-[#f5f5f5] px-2 py-0.5 text-[10px] font-semibold text-ink-soft">
            {profile.touchesRepo ? "Writes to the repo" : "Read-only"}
          </span>
        </div>
        {status && (
          <span
            className={cn(
              "text-[11.5px] font-medium",
              status === "Saved" ? "text-emerald-600" : "text-red-600",
            )}
          >
            {status}
          </span>
        )}
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
            Harness
          </span>
          <input
            value={draft.harness}
            onChange={(event) => setDraft({ ...draft, harness: event.target.value })}
            placeholder="ZELIO_HARNESS or pi"
            aria-label={`${profile.name} harness`}
            className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 font-mono text-[12px] text-ink outline-none focus:border-line-strong"
          />
        </label>

        <label className="block min-w-0">
          <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
            Model
          </span>
          <input
            value={draft.model}
            onChange={(event) => setDraft({ ...draft, model: event.target.value })}
            list={listId}
            placeholder="harness default"
            aria-label={`${profile.name} model`}
            className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 font-mono text-[12px] text-ink outline-none focus:border-line-strong"
          />
          <datalist id={listId}>
            {models.map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
        </label>
      </div>

      <p className="mt-2 text-[11.5px] leading-snug text-ink-faint">
        {discovering
          ? "Asking the harness for its models…"
          : modelError
            ? `Model list unavailable: ${modelError}. Type a model id instead; saving still works.`
            : `${models.length} model${models.length === 1 ? "" : "s"} from the harness. The field stays free text.`}
      </p>

      <p className="mt-2 text-[11.5px] leading-snug text-ink-faint">
        {profile.skills.length > 0
          ? `Attached: ${profile.skills
              .map((id) => skills.find((skill) => skill.id === id)?.name ?? id)
              .join(", ")}`
          : "No skills attached"}
      </p>

      <div className="mt-3">
        <label className="block sm:max-w-[220px]">
          <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
            Thinking
          </span>
          <select
            value={draft.thinking}
            onChange={(event) =>
              setDraft({ ...draft, thinking: event.target.value as AgentProfile["thinking"] })
            }
            aria-label={`${profile.name} thinking`}
            className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-[12.5px] text-ink outline-none focus:border-line-strong"
          >
            {THINKING_LEVELS.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="mt-3 block min-w-0">
        <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
          Extra prompt
        </span>
        <textarea
          value={draft.extraPrompt}
          onChange={(event) => setDraft({ ...draft, extraPrompt: event.target.value })}
          rows={4}
          placeholder="Appended after the base prompt, never instead of it."
          aria-label={`${profile.name} extra prompt`}
          className="mt-1 max-h-[240px] min-h-[96px] w-full resize-y overflow-y-auto rounded-lg border border-line bg-white px-3 py-2 text-[12.5px] leading-relaxed text-ink outline-none focus:border-line-strong"
        />
      </label>

      <div className="mt-3 min-w-0">
        <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
          Attached skills
        </span>
        {skills.length === 0 ? (
          <p className="mt-1 text-[11.5px] text-ink-faint">
            The library is empty. Add a skill below, then attach it here.
          </p>
        ) : (
          <div className="mt-1 grid gap-1.5 rounded-lg border border-line bg-[#fafafa] p-2.5">
            {skills.map((skill) => {
              const attached = draft.skills.includes(skill.id);
              return (
                <label
                  key={skill.id}
                  className="flex min-w-0 items-start gap-2 text-[12px] text-ink-soft"
                >
                  <input
                    type="checkbox"
                    checked={attached}
                    onChange={() =>
                      setDraft({
                        ...draft,
                        skills: attached
                          ? draft.skills.filter((id) => id !== skill.id)
                          : [...draft.skills, skill.id],
                      })
                    }
                    aria-label={`${profile.name} attach ${skill.name}`}
                    className="mt-0.5"
                  />
                  <span className="min-w-0 truncate">{skill.name || "Untitled skill"}</span>
                </label>
              );
            })}
          </div>
        )}
        <p className="mt-1 text-[11px] leading-snug text-ink-faint">
          Saved skills are appended after the extra prompt, in library order.
        </p>
      </div>

      <div className="mt-3 flex items-center justify-end">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="rounded-lg bg-ink px-3 py-1.5 text-[12.5px] font-semibold text-white disabled:opacity-50"
        >
          {saving ? "Saving…" : `Save ${profile.name}`}
        </button>
      </div>
    </article>
  );
}

function SkillCard({
  api,
  skill,
  onSaved,
  onDeleted,
}: {
  api: ReturnType<typeof createApi>;
  skill: Skill;
  onSaved: (skill: Skill) => void;
  onDeleted: (id: string) => void;
}) {
  const [draft, setDraft] = useState({ name: skill.name, text: skill.text });
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const save = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const saved = await api.updateSkill(skill.id, draft);
      setDraft({ name: saved.name, text: saved.text });
      onSaved(saved);
      setStatus("Saved");
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : "Could not save this skill");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setDeleting(true);
    setStatus(null);
    try {
      await api.deleteSkill(skill.id);
      onDeleted(skill.id);
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : "Could not delete this skill");
      setDeleting(false);
    }
  };

  return (
    <article className="rounded-2xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <input
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          aria-label={`${skill.name} skill name`}
          className="min-w-0 flex-1 rounded-lg border border-line bg-white px-3 py-2 text-[13px] font-semibold text-ink outline-none focus:border-line-strong"
        />
        {status && (
          <span
            className={cn(
              "text-[11.5px] font-medium",
              status === "Saved" ? "text-emerald-600" : "text-red-600",
            )}
          >
            {status}
          </span>
        )}
      </div>
      <textarea
        value={draft.text}
        onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        rows={4}
        aria-label={`${skill.name} skill text`}
        className="mt-2 max-h-[280px] min-h-[96px] w-full resize-y overflow-y-auto rounded-lg border border-line bg-white px-3 py-2 text-[12.5px] leading-relaxed text-ink outline-none focus:border-line-strong"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => void remove()}
          disabled={deleting || saving}
          className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-[12px] font-medium text-red-700 disabled:opacity-50"
        >
          {deleting ? "Deleting…" : "Delete skill"}
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || deleting}
          className="rounded-lg bg-ink px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save skill"}
        </button>
      </div>
    </article>
  );
}

function SkillsLibrary({
  api,
  skills,
  onCreated,
  onSaved,
  onDeleted,
}: {
  api: ReturnType<typeof createApi>;
  skills: Skill[];
  onCreated: (skill: Skill) => void;
  onSaved: (skill: Skill) => void;
  onDeleted: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const skill = await api.createSkill({ name, text });
      onCreated(skill);
      setName("");
      setText("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the skill");
    } finally {
      setCreating(false);
    }
  };

  return (
    <section className="mt-8" aria-label="Skills library">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-ink">Skills library</h2>
          <p className="mt-1 text-[12.5px] text-ink-soft">
            Write a block of instructions once, then attach it to any profile.
          </p>
        </div>
      </div>

      <div className="mt-3 rounded-2xl border border-line bg-[#fafafa] p-4">
        <div className="grid gap-2 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)_auto]">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Skill name"
            aria-label="New skill name"
            className="rounded-lg border border-line bg-white px-3 py-2 text-[12.5px] text-ink outline-none focus:border-line-strong"
          />
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Instructions every attached run receives"
            aria-label="New skill text"
            className="rounded-lg border border-line bg-white px-3 py-2 text-[12.5px] text-ink outline-none focus:border-line-strong"
          />
          <button
            type="button"
            onClick={() => void create()}
            disabled={creating}
            className="rounded-lg bg-ink px-3 py-2 text-[12.5px] font-semibold whitespace-nowrap text-white disabled:opacity-50"
          >
            {creating ? "Adding…" : "Add skill"}
          </button>
        </div>
        {error && <p className="mt-2 text-[11.5px] text-red-600">{error}</p>}
      </div>

      {skills.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-ink-faint">
          No skills yet. The library stays here so the first one has a home.
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          {skills.map((skill) => (
            <SkillCard
              key={skill.id}
              api={api}
              skill={skill}
              onSaved={onSaved}
              onDeleted={onDeleted}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function AgentsPage({ api }: { api: ReturnType<typeof createApi> }) {
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([api.profiles(), api.skills()])
      .then(([loadedProfiles, loadedSkills]) => {
        if (!live) return;
        setProfiles(loadedProfiles);
        setSkills(loadedSkills);
        setLoaded(true);
      })
      .catch((cause: unknown) => {
        if (!live) return;
        setError(
          cause instanceof Error
            ? `Could not load the agents: ${cause.message}`
            : "Could not load the agents",
        );
        setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [api]);

  const replace = (saved: AgentProfile) =>
    setProfiles((current) =>
      current.map((profile) => (profile.name === saved.name ? saved : profile)),
    );

  const addSkill = (skill: Skill) => setSkills((current) => [...current, skill]);
  const replaceSkill = (saved: Skill) =>
    setSkills((current) => current.map((skill) => (skill.id === saved.id ? saved : skill)));
  const removeSkill = (id: string) => {
    setSkills((current) => current.filter((skill) => skill.id !== id));
    // The server detached the skill everywhere, so the cards need the fresh ids.
    api
      .profiles()
      .then(setProfiles)
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "Could not refresh the profiles"),
      );
  };

  const reset = async () => {
    setResetting(true);
    setError(null);
    try {
      setProfiles(await api.resetProfiles());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not reset the profiles");
    } finally {
      setResetting(false);
    }
  };

  return (
    <PageShell
      eyebrow="Agents"
      title="Who runs your tickets"
      description="Each profile carries its own harness, model, thinking level and extra prompt. The base rules stay intact; extra instructions are appended after them."
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12.5px] text-ink-soft">
          Permissions are fixed in code. What runs, and how hard it thinks, is yours to set here.
        </p>
        <button
          type="button"
          onClick={() => void reset()}
          disabled={resetting}
          className="rounded-lg border border-line bg-white px-3 py-1.5 text-[12.5px] font-medium text-ink-soft disabled:opacity-50"
        >
          {resetting ? "Resetting…" : "Reset to seed"}
        </button>
      </div>

      {error && (
        <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-700">
          {error}
        </p>
      )}

      {!loaded ? (
        <p className="mt-6 text-[12.5px] text-ink-faint">Loading agents…</p>
      ) : (
        <>
          <SkillsLibrary
            api={api}
            skills={skills}
            onCreated={addSkill}
            onSaved={replaceSkill}
            onDeleted={removeSkill}
          />

          {profiles.length === 0 && !error && (
            <p className="mt-6 text-[12.5px] text-ink-soft">
              No agent profiles. Reset to seed to bring back the four defaults.
            </p>
          )}
          <div className="mt-4 grid items-start gap-4 sm:grid-cols-2">
            {profiles.map((profile) => (
              <AgentCard
                key={profile.name}
                api={api}
                profile={profile}
                skills={skills}
                onSaved={replace}
              />
            ))}
          </div>
        </>
      )}
    </PageShell>
  );
}

export function SettingsPage() {
  return (
    <PageShell
      eyebrow="Settings"
      title="Board settings"
      description="Notifications, run limits, and the one destructive action that needs a terminal."
    >
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] text-amber-800">
        These controls are a preview. Changes are local to this page and are not persisted yet.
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
              className="cursor-not-allowed rounded-lg border border-red-200 bg-white px-3 py-1.5 text-[12.5px] font-medium text-red-700 opacity-60"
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
        className="mt-1 w-full rounded-lg border border-line bg-[#fafafa] px-3 py-2 text-[12.5px] text-ink outline-none"
      />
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
          on ? "bg-ink" : "bg-[#d9d9d9]",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow-sm transition-transform",
            on && "translate-x-4",
          )}
        />
      </button>
    </div>
  );
}
