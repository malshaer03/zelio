import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import {
  Code2,
  FileText,
  Info,
  Layers3,
  ChartNoAxesColumnIncreasing,
  Check,
  ChevronDown,
  FolderGit2,
  LayoutGrid,
  List,
  Moon,
  NotebookPen,
  Plus,
  Search,
  ShieldCheck,
  Star,
  Zap,
  Sun,
  Trash2,
  X,
} from "lucide-react";

import {
  emptyWorkflow,
  hasWorkflow,
  STAGE_CHECKS,
  WORKFLOW_STAGES,
  type StageWorkflow,
  type WorkflowStage,
} from "../../run/workflow.js";
import type {
  AgentProfile,
  BoardSettings,
  CloudAccount,
  ProfilePatch,
  ProviderAuthStatus,
  ProviderKeyId,
  ProviderStatuses,
  RepoEntry,
  SignInId,
  SignInState,
  RepoStatus,
  createApi,
} from "../lib/api";
import { THINKING_LEVELS } from "../../run/thinking.js";
import { useBoardMode } from "../lib/board-mode";
import { useTheme, type Theme } from "../lib/theme";
import { cn, formatRunCost } from "../lib/utils";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "./ui/drawer";
import { HarnessIcon } from "./harness-icon";
import { ModelIcon } from "./brand-icons";
import { ProfileAvatar } from "./profile-avatar";

/** The level id is saved; the label is its reader friendly name. */
function thinkingLabel(level: string): string {
  return level.charAt(0).toUpperCase() + level.slice(1);
}

/** The three fields a run inherits from its profile. */
type AgentDraft = Pick<AgentProfile, "harness" | "model" | "thinking" | "extraPrompt">;

/**
 * Discovery is a hint, so a pause in typing is enough. A failed lookup leaves
 * the field editable and says why the list is empty.
 */
function useAgentModels(api: ReturnType<typeof createApi>, harness: string) {
  const [models, setModels] = useState<string[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);

  useEffect(() => {
    let live = true;
    setDiscovering(true);
    const timer = window.setTimeout(() => {
      api
        .agentModels(harness)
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
  }, [api, harness]);

  return { models, modelError, discovering };
}

/**
 * Runtime fields for each role in the board's agent editor.
 */
function AgentFields({
  name,
  draft,
  effectiveHarness,
  onChange,
  harnessRef,
  models,
  modelHint,
}: {
  name: string;
  draft: AgentDraft;
  effectiveHarness: string;
  onChange: (patch: Partial<AgentDraft>) => void;
  harnessRef?: RefObject<HTMLInputElement | null>;
  models: string[];
  modelHint: string;
}) {
  const [customModel, setCustomModel] = useState(false);
  const [customHarness, setCustomHarness] = useState(false);
  const standardHarnesses = ["pi", "codex", "claude"];
  const shownHarness = draft.harness || effectiveHarness;
  const shownModel = draft.model;
  const knownHarness = standardHarnesses.includes(shownHarness);
  const knownModel = models.includes(shownModel);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="text-[12px] font-medium text-ink-soft">Harness</span>
          <span className="relative mt-1.5 block">
            <HarnessIcon
              harness={shownHarness}
              className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-ink-soft"
            />
            <select
              value={customHarness ? "__custom__" : draft.harness || "__default__"}
              onChange={(event) => {
                if (event.target.value === "__custom__") setCustomHarness(true);
                else if (event.target.value === "__default__") {
                  setCustomHarness(false);
                  onChange({ harness: "" });
                } else {
                  setCustomHarness(false);
                  onChange({ harness: event.target.value });
                }
              }}
              aria-label={`${name} harness`}
              className="w-full min-w-0 appearance-none rounded-lg border border-line bg-surface py-2 pr-9 pl-9 text-[12.5px] text-ink"
            >
              <option value="__default__">
                {effectiveHarness === "claude"
                  ? "Claude Code"
                  : effectiveHarness === "codex"
                    ? "Codex"
                    : effectiveHarness === "pi"
                      ? "Pi"
                      : effectiveHarness}{" "}
                (Machine default)
              </option>
              {standardHarnesses.map((harness) => (
                <option key={harness} value={harness}>
                  {harness === "claude" ? "Claude Code" : harness === "codex" ? "Codex" : "Pi"}
                </option>
              ))}
              {!knownHarness && shownHarness && (
                <option value={shownHarness}>{shownHarness} (saved custom)</option>
              )}
              <option value="__custom__">Custom command…</option>
            </select>
            <ChevronDown
              aria-hidden
              className="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 text-ink-faint"
            />
          </span>
          {!draft.harness && <p className="mt-1 text-[10.5px] text-ink-faint">Machine default</p>}
          {(customHarness || (!knownHarness && shownHarness)) && (
            <input
              ref={harnessRef}
              value={draft.harness}
              onChange={(event) => onChange({ harness: event.target.value })}
              placeholder="Harness command"
              aria-label={`${name} custom harness`}
              className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[12.5px] text-ink"
            />
          )}
        </label>

        <label className="block min-w-0">
          <span className="text-[12px] font-medium text-ink-soft">Model</span>
          <span className="relative mt-1.5 block">
            <ModelIcon
              model={shownModel}
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            />
            <select
              value={customModel || (draft.model && !knownModel) ? "__custom__" : draft.model}
              onChange={(event) => {
                if (event.target.value === "__custom__") {
                  setCustomModel(true);
                  onChange({ model: "" });
                } else if (event.target.value === "") {
                  setCustomModel(false);
                  onChange({ model: "" });
                } else {
                  setCustomModel(false);
                  onChange({ model: event.target.value });
                }
              }}
              aria-label={`${name} model`}
              className="w-full min-w-0 appearance-none rounded-lg border border-line bg-surface py-2 pr-9 pl-9 text-[12.5px] text-ink"
            >
              <option value="">Harness default</option>
              {models.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
              {shownModel && !knownModel && (
                <option value={shownModel}>{shownModel} (saved custom)</option>
              )}
              <option value="__custom__">Custom model id…</option>
            </select>
            <ChevronDown
              aria-hidden
              className="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 text-ink-faint"
            />
          </span>
          {(customModel || (shownModel !== "" && !knownModel)) && (
            <input
              value={draft.model}
              onChange={(event) => onChange({ model: event.target.value })}
              placeholder="Model id"
              aria-label={`${name} custom model`}
              className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[12.5px] text-ink"
            />
          )}
          {modelHint && (
            <p
              className="mt-1.5 truncate text-[11px] leading-snug text-ink-faint"
              title={modelHint}
            >
              {modelHint}
            </p>
          )}
        </label>
      </div>

      <div className="mt-4">
        <div className="mb-1.5 flex items-center gap-2">
          <span className="text-[12px] font-medium text-ink-soft">Thinking effort</span>
          <span
            className="group relative inline-flex"
            title="Higher effort can improve reasoning but uses more time and tokens."
          >
            <Info className="size-3.5 text-ink-faint" aria-label="Thinking effort information" />
          </span>
          <select
            aria-label={`${name} advanced thinking`}
            value={
              (["low", "medium", "high", "max"] as string[]).includes(draft.thinking)
                ? ""
                : draft.thinking
            }
            onChange={(event) => {
              if (event.target.value)
                onChange({ thinking: event.target.value as AgentProfile["thinking"] });
            }}
            className="ml-auto max-w-[130px] rounded-md border border-line bg-surface px-2 py-1 text-[10.5px] text-ink-soft"
          >
            <option value="">More levels…</option>
            {THINKING_LEVELS.filter(
              (level) => !["low", "medium", "high", "max"].includes(level),
            ).map((level) => (
              <option key={level} value={level}>
                {thinkingLabel(level)}
              </option>
            ))}
          </select>
        </div>
        <div
          className="grid grid-cols-2 overflow-hidden rounded-lg border border-line sm:grid-cols-4"
          role="group"
          aria-label={`${name} thinking effort`}
        >
          {["low", "medium", "high", "max"].map((level, index) => {
            const selected = draft.thinking === level;
            return (
              <button
                key={level}
                type="button"
                aria-label={`${name} thinking ${level}`}
                aria-pressed={selected}
                onClick={() => onChange({ thinking: level as AgentProfile["thinking"] })}
                className={cn(
                  "flex min-h-10 items-center justify-center gap-1.5 border-b border-line px-2 text-[12px] transition-colors sm:border-r sm:border-b-0 last:border-0",
                  selected
                    ? "bg-brand-soft font-semibold text-brand-soft-ink ring-1 ring-inset ring-brand"
                    : "bg-surface text-ink-soft hover:bg-muted",
                )}
              >
                <Zap
                  className="size-3.5"
                  fill={
                    index < ["low", "medium", "high", "max"].indexOf(draft.thinking) + 1
                      ? "currentColor"
                      : "none"
                  }
                  aria-hidden
                />
                {thinkingLabel(level)}
              </button>
            );
          })}
        </div>
        {(["low", "medium", "high", "max"] as string[]).includes(draft.thinking) ? (
          <p className="mt-1.5 text-[11px] leading-snug text-ink-faint">
            {
              (
                {
                  low: "Fast, low-cost implementation and iterative changes.",
                  medium: "Balanced reasoning for everyday changes.",
                  high: "Deeper analysis, thorough reviews, and edge cases.",
                  max: "Maximum effort for the hardest problems.",
                } as Record<string, string>
              )[draft.thinking]
            }
          </p>
        ) : (
          <p className="mt-1.5 text-[11px] leading-snug text-ink-faint">
            Advanced effort: {thinkingLabel(draft.thinking)}.
          </p>
        )}
      </div>
    </>
  );
}

export function PageShell({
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
  home,
  added,
  reposLoaded,
  onOpenBoard,
  onAddRepo,
  onPickRepo,
  onRemoveRepo,
}: {
  repo: RepoStatus | null;
  /** The board's own folder. */
  home: { name: string; root: string } | null;
  /** Repos added to this board, in the order the server lists them. */
  added: RepoEntry[];
  reposLoaded: boolean;
  onOpenBoard: () => void;
  onPickRepo?: () => Promise<string | null>;
  onAddRepo: (path: string) => Promise<void>;
  onRemoveRepo: (name: string) => Promise<void>;
}) {
  const { canWrite } = useBoardMode();
  const project = repo?.name ?? "Zelio";
  const index = repo?.index;
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [starred, setStarred] = useState(false);
  /** The Add repo tile and the Repositories form share one add flow through these refs. */
  const addFormRef = useRef<HTMLFormElement>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);

  const matched = project.toLowerCase().includes(query.trim().toLowerCase());
  const indexed = index ? `${index.file_count.toLocaleString()} files indexed` : "Not indexed yet";

  /** With a native picker the form submits straight to it; without one, the tile opens the path field. */
  const addRepo = () => {
    if (!canWrite) return;
    if (onPickRepo) {
      addFormRef.current?.requestSubmit();
      return;
    }
    pathInputRef.current?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl px-8 py-10">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-[32px] font-semibold tracking-[-0.03em] text-ink">Repos</h1>

          <label className="relative block w-[250px]">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint"
              strokeWidth={2}
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search repos..."
              aria-label="Search repos"
              className="h-10 w-full rounded-lg border border-line bg-surface pr-3 pl-9 text-[13px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-line-strong"
            />
          </label>
        </div>

        {reposLoaded && !home && (
          <p className="mt-5 rounded-lg border border-line bg-surface px-4 py-3 text-[13px] text-ink-soft">
            This folder is not a Git repository. Add a local repository below to get started.
            {added.length > 0 && (
              <button
                type="button"
                onClick={onOpenBoard}
                className="ml-1 font-medium text-ink underline underline-offset-2"
              >
                Open board
              </button>
            )}
          </p>
        )}

        <div className="mt-9 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[12.5px] text-ink-faint">
            <LayoutGrid className="size-4" strokeWidth={1.8} />
            <span className="tabular-nums">
              {matched ? 1 : 0} Repo{matched ? "" : "s"}
            </span>
            <span className="h-4 w-px bg-line" />
            <span>Sort By: Recent activity</span>
            <ChevronDown className="size-3.5" strokeWidth={1.8} />
          </div>

          <div className="flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5">
            <button
              type="button"
              aria-label="Grid view"
              aria-pressed={view === "grid"}
              onClick={() => setView("grid")}
              className={`grid size-8 place-items-center rounded-md transition-colors ${
                view === "grid" ? "bg-picked text-ink" : "text-ink-faint hover:text-ink"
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
                view === "list" ? "bg-picked text-ink" : "text-ink-faint hover:text-ink"
              }`}
            >
              <List className="size-4" strokeWidth={1.8} />
            </button>
          </div>
        </div>

        {!matched ? (
          <div className="mt-8 flex min-h-[220px] flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-surface/50 p-8 text-center">
            <Search className="size-5 text-ink-faint" strokeWidth={1.8} />
            <p className="mt-3 text-[13.5px] font-medium text-ink">
              No repos match “{query.trim()}”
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
            {home && (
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
                    aria-label={starred ? "Unstar repo" : "Star repo"}
                    title={starred ? "Unstar repo" : "Star repo"}
                    className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-ink-faint transition-colors hover:bg-muted hover:text-ink-soft"
                  >
                    <Star
                      className={`size-4 ${starred ? "fill-amber-400 text-amber-500" : ""}`}
                      strokeWidth={1.8}
                    />
                  </button>
                </div>

                <div
                  className="mt-4 flex h-[190px] items-center justify-center rounded-lg border border-line bg-sunken"
                  aria-hidden
                  style={{
                    backgroundImage: "radial-gradient(circle, #dcdcdc 1px, transparent 1.1px)",
                    backgroundSize: "14px 14px",
                  }}
                >
                  <span className="grid size-12 place-items-center rounded-xl border border-line bg-surface text-ink shadow-sm">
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
            )}

            <button
              type="button"
              onClick={addRepo}
              disabled={!canWrite}
              className="flex min-h-[280px] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-surface/50 p-6 text-center transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="grid size-10 place-items-center rounded-xl bg-surface text-ink-faint shadow-sm">
                <Plus className="size-5" strokeWidth={1.8} />
              </span>
              <span className="mt-3 text-[13.5px] font-medium text-ink">Add repo</span>
              <span className="mt-1 max-w-[220px] text-[12px] leading-relaxed text-ink-faint">
                Pick a folder to add it to Repositories.
              </span>
            </button>
          </div>
        ) : (
          <div className="mt-5 overflow-hidden rounded-xl border border-line bg-surface">
            {home && (
              <button
                type="button"
                onClick={onOpenBoard}
                className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-soft-ink">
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
            )}
            <button
              type="button"
              onClick={addRepo}
              disabled={!canWrite}
              className="flex w-full items-center gap-2 border-t border-line px-4 py-3 text-left text-[12px] text-ink-faint transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="size-4" strokeWidth={1.8} />
              Add repo
              <span className="text-line-strong">·</span>
              <span>pick a folder</span>
            </button>
          </div>
        )}

        <RepositoriesSection
          home={home}
          added={added}
          canWrite={canWrite}
          formRef={addFormRef}
          pathInputRef={pathInputRef}
          onAddRepo={onAddRepo}
          onPickRepo={onPickRepo}
          onRemoveRepo={onRemoveRepo}
        />
      </div>
    </div>
  );
}

/**
 * The repos this board covers. The home repo is listed but cannot be removed;
 * an added repo can be detached, which archives its cards and leaves its folder.
 */
function RepositoriesSection({
  home,
  added,
  canWrite,
  formRef,
  pathInputRef,
  onAddRepo,
  onPickRepo,
  onRemoveRepo,
}: {
  home: { name: string; root: string } | null;
  added: RepoEntry[];
  canWrite: boolean;
  formRef: RefObject<HTMLFormElement | null>;
  pathInputRef: RefObject<HTMLInputElement | null>;
  onPickRepo?: () => Promise<string | null>;
  onAddRepo: (path: string) => Promise<void>;
  onRemoveRepo: (name: string) => Promise<void>;
}) {
  const [path, setPath] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = path.trim();
    if ((!onPickRepo && !value) || adding) return;
    setAdding(true);
    setAddError(null);
    try {
      const selected = onPickRepo ? await onPickRepo() : value;
      if (selected === null) return;
      await onAddRepo(selected);
      setPath("");
    } catch (cause: unknown) {
      setAddError(cause instanceof Error ? cause.message : "Could not add that repo.");
    } finally {
      setAdding(false);
    }
  };

  const remove = async (name: string) => {
    const confirmed = window.confirm(
      `Remove ${name} from this board? Its cards will be archived, not deleted. The folder itself is not touched.`,
    );
    if (!confirmed) return;
    setRemoveError(null);
    try {
      await onRemoveRepo(name);
    } catch (cause: unknown) {
      setRemoveError(cause instanceof Error ? cause.message : "Could not remove that repo.");
    }
  };

  const rowClass = "flex items-center gap-3 px-4 py-3.5";

  return (
    <section aria-labelledby="repositories-heading" className="mt-12">
      <h2
        id="repositories-heading"
        className="text-[18px] font-semibold tracking-[-0.01em] text-ink"
      >
        Repositories
      </h2>
      <p className="mt-1 text-[12.5px] text-ink-faint">
        A card for an added repository runs in its own checkout.
      </p>

      <ul className="mt-4 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
        {home && (
          <li className={rowClass}>
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-soft-ink">
              <FolderGit2 className="size-4" strokeWidth={1.8} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-semibold text-ink">
                {home.name}
              </span>
              {home.root && (
                <span className="mt-0.5 block truncate font-mono text-[11.5px] text-ink-faint">
                  {home.root}
                </span>
              )}
            </span>
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-ink-soft">
              Home
            </span>
          </li>
        )}
        {added.map((item) => (
          <li key={item.name} className={rowClass}>
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-ink-soft">
              <FolderGit2 className="size-4" strokeWidth={1.8} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-semibold text-ink">
                {item.name}
              </span>
              <span className="mt-0.5 block truncate font-mono text-[11.5px] text-ink-faint">
                {item.root}
              </span>
            </span>
            {canWrite && (
              <button
                type="button"
                onClick={() => void remove(item.name)}
                aria-label={`Remove ${item.name}`}
                className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium text-ink-soft hover:bg-muted hover:text-danger-ink"
              >
                <Trash2 className="size-3.5" strokeWidth={1.8} />
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>

      {removeError && (
        <p role="alert" className="mt-2 text-[12.5px] text-danger-ink">
          {removeError}
        </p>
      )}

      {canWrite && (
        <form
          ref={formRef}
          onSubmit={submit}
          aria-label="Add repo"
          className="mt-4 flex flex-col gap-2 sm:flex-row"
        >
          {!onPickRepo && (
            <>
              <label className="sr-only" htmlFor="add-repo-path">
                Folder path
              </label>
              <input
                ref={pathInputRef}
                id="add-repo-path"
                type="text"
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder="/absolute/path/to/repository"
                autoComplete="off"
                spellCheck={false}
                className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 font-mono text-[13px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-line-strong"
              />
            </>
          )}
          <button
            type="submit"
            disabled={adding || (!onPickRepo && !path.trim())}
            className="h-10 rounded-lg bg-brand px-4 text-[13px] font-semibold text-white transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {adding ? "Adding…" : "Add repo"}
          </button>
        </form>
      )}
      {addError && (
        <p role="alert" className="mt-2 text-[12.5px] text-danger-ink">
          {addError}
        </p>
      )}
    </section>
  );
}

export function InsightsPage({ api }: { api: ReturnType<typeof createApi> }) {
  /**
   * The spend tile is the one number this page measures today: what every run
   * on this board cost, in dollars. A failed read leaves it at "—" with the
   * reason beside it: a board that is unreachable must not look like a board
   * that spent nothing.
   */
  const [spend, setSpend] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .metrics()
      .then((metrics) => {
        if (!live) return;
        setSpend(metrics.cost);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!live) return;
        setSpend(null);
        setError(cause instanceof Error ? cause.message : "could not load insights");
      });
    return () => {
      live = false;
    };
  }, [api]);

  const tiles: [string, string, string][] = [
    ["Planner p50", "Median turn", "—"],
    ["Planner p90", "Slow turn", "—"],
    ["Runs", "Recent tickets", "—"],
    ["Spend", "Dollars, summed over runs", spend === null ? "—" : formatRunCost(spend)],
  ];

  return (
    <PageShell
      eyebrow="Insights"
      title="How the crew is doing"
      description="Planner latency, run outcomes, failures, and retries — measured from this board, not estimated."
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map(([label, hint, value]) => (
          <div key={label} className="rounded-2xl border border-line bg-surface p-4">
            <p className="text-[11px] font-medium text-ink-faint">{label}</p>
            <p
              className="mt-2 text-[24px] font-semibold tracking-[-0.02em] text-ink tabular-nums"
              data-insight-tile={label.toLowerCase().replaceAll(" ", "-")}
            >
              {value}
            </p>
            <p className="mt-1 text-[11.5px] text-ink-faint">{hint}</p>
          </div>
        ))}
      </div>

      {error && (
        <p
          className="mt-3 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[12px] text-danger-ink"
          data-insights-error=""
        >
          {error}
        </p>
      )}

      <div className="mt-6 flex min-h-[280px] flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-surface/50 p-8 text-center">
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

export function IntegrationsPage({
  api,
  canManage,
}: {
  api: ReturnType<typeof createApi>;
  /** Sign-in and key controls exist only where the local board is the user. */
  canManage: boolean;
}) {
  const [providers, setProviders] = useState<ProviderStatuses | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [checking, setChecking] = useState(false);
  const [harnessModels, setHarnessModels] = useState<Record<string, string[]>>({});
  const [modelErrors, setModelErrors] = useState<Record<string, string>>({});
  const [hiddenModels, setHiddenModels] = useState<Record<string, string[]>>({});
  const modelSaveQueue = useRef(Promise.resolve());

  const refresh = async () => {
    setChecking(true);
    try {
      setProviders(await api.providers());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not check provider connections");
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    void refresh();
    for (const harness of ["claude", "codex", "pi"])
      void api
        .agentModels(harness, true)
        .then((list) => {
          setHarnessModels((current) => ({ ...current, [harness]: list.models }));
          setHiddenModels((current) => ({ ...current, [harness]: list.hiddenModels ?? [] }));
          if (list.error) setModelErrors((current) => ({ ...current, [harness]: list.error! }));
        })
        .catch(() => {
          setHarnessModels((current) => ({ ...current, [harness]: [] }));
          setModelErrors((current) => ({ ...current, [harness]: "model discovery failed" }));
        });
  }, []);

  // A running login is polled, so its row flips to signed in as soon as the CLI's check passes.
  const signingIn = providers
    ? Object.values(providers.signIns).some((run) => run.state === "running")
    : false;
  useEffect(() => {
    if (!signingIn) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [signingIn]);

  const signIn = async (provider: SignInId) => {
    setError(null);
    try {
      await api.signIn(provider);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start sign-in");
    }
    await refresh();
  };

  const saveKey = async (provider: ProviderKeyId, key: string) => {
    await api.saveProviderKey(provider, key);
    await refresh();
  };

  const installPi = async () => {
    setInstalling(true);
    setError(null);
    try {
      await api.installPi();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not install Pi");
    } finally {
      setInstalling(false);
    }
  };

  const copy = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      setError("Could not copy the command. You can select and copy it instead.");
    }
  };

  /** Saves one model's visibility; the switch follows the saved list, never an unsaved choice. */
  const setModelVisible = (harness: string, model: string, visible: boolean) => {
    modelSaveQueue.current = modelSaveQueue.current.then(async () => {
      try {
        const settings = await api.settings();
        const current = settings.hiddenModels ?? {};
        const next = {
          ...current,
          [harness]: visible
            ? (current[harness] ?? []).filter((item) => item !== model)
            : [...new Set([...(current[harness] ?? []), model])],
        };
        const saved = await api.saveSettings({ hiddenModels: next });
        setHiddenModels(saved.hiddenModels ?? next);
        setError(null);
      } catch (cause) {
        const settings = await api.settings().catch(() => null);
        if (settings) setHiddenModels(settings.hiddenModels ?? {});
        setError(cause instanceof Error ? cause.message : "Could not save model visibility");
      }
    });
  };

  /** One pill switch per discovered model, shown inside that harness's own box. */
  const harnessModelList = (harness: "claude" | "codex" | "pi") => {
    const models = harnessModels[harness];
    const hidden = hiddenModels[harness] ?? [];
    if (models === undefined || models.length === 0) {
      return (
        <p className="mb-3 text-[12px] text-ink-faint">
          {models === undefined
            ? "Loading models…"
            : modelErrors[harness]
              ? "Could not list models"
              : "No models available"}
        </p>
      );
    }
    return (
      <div aria-label={`${harness} models`} className="mb-3 flex flex-col divide-y divide-line">
        {models.map((model) => {
          const visible = !hidden.includes(model);
          return (
            <div key={model} className="flex items-center justify-between gap-4 py-2.5">
              <span className="min-w-0 truncate text-[12.5px] text-ink">{model}</span>
              <button
                type="button"
                role="switch"
                aria-checked={visible}
                aria-label={model}
                disabled={!canManage}
                onClick={() => setModelVisible(harness, model, !visible)}
                className={cn(
                  "relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-40",
                  visible ? "bg-ink" : "bg-line-strong",
                )}
              >
                <span
                  className={cn(
                    "absolute top-0.5 left-0.5 size-5 rounded-full bg-canvas shadow-sm transition-transform",
                    visible && "translate-x-4",
                  )}
                />
              </button>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <PageShell
      eyebrow="Providers"
      title="AI providers"
      description="Connect coding agents and model providers Zelio can run on this machine. Credentials stay in their native CLI configuration."
    >
      <div className="flex flex-col gap-3">
        <ProviderRow
          name="Claude Code"
          models={harnessModelList("claude")}
          subtitle="Use a Claude subscription or Anthropic API key."
          status={statusLabel(providers?.claude, providers?.installed.claude)}
          loading={!providers}
          onRefresh={() => void refresh()}
        >
          <ProviderMethod
            label="Claude subscription"
            status={methodLabel(providers?.claude, "claude.ai")}
            instruction="Run `claude auth login` in a terminal on the board machine."
            onCopy={copy}
            control={
              canManage ? (
                <SignInControl
                  run={providers?.signIns.claude}
                  signedIn={providers?.claude.ok === true}
                  onStart={() => void signIn("claude")}
                />
              ) : undefined
            }
          />
          <ProviderMethod
            label="Anthropic API key"
            status={methodLabel(providers?.claude, "api-key")}
            instruction="Set `ANTHROPIC_API_KEY` in the environment used to launch Zelio, then restart Zelio."
            onCopy={copy}
          />
        </ProviderRow>
        <ProviderRow
          name="OpenAI Codex"
          models={harnessModelList("codex")}
          subtitle="Use ChatGPT subscription access or an OpenAI API key."
          status={statusLabel(providers?.openai, providers?.installed.codex)}
          loading={!providers}
          onRefresh={() => void refresh()}
        >
          <ProviderMethod
            label="ChatGPT subscription"
            status={methodLabel(providers?.openai, "chatgpt")}
            instruction="Run `codex login` in a terminal on the board machine."
            onCopy={copy}
            control={
              canManage ? (
                <SignInControl
                  run={providers?.signIns.codex}
                  signedIn={providers?.openai.ok === true}
                  onStart={() => void signIn("codex")}
                />
              ) : undefined
            }
          />
          <ProviderMethod
            label="OpenAI API key"
            status={methodLabel(providers?.openai, "api-key")}
            instruction="Set `OPENAI_API_KEY`, then run `printenv OPENAI_API_KEY | codex login --with-api-key`."
            onCopy={copy}
            control={
              canManage ? (
                <ApiKeyControl
                  label="OpenAI API key for Codex"
                  onSave={(key) => saveKey("openai", key)}
                />
              ) : undefined
            }
          />
        </ProviderRow>
        <ProviderRow
          name="Pi"
          models={harnessModelList("pi")}
          subtitle="A local agent runner for subscriptions and API-key providers."
          status={statusLabel(null, providers?.installed.pi)}
          loading={!providers}
          action={
            !providers?.installed.pi && providers ? (
              <button
                type="button"
                disabled={installing}
                onClick={() => void installPi()}
                className="rounded-lg bg-ink px-3 py-2 text-[12px] font-semibold text-canvas disabled:opacity-50"
              >
                {installing ? "Installing…" : "Install Pi"}
              </button>
            ) : undefined
          }
          onRefresh={() => void refresh()}
        >
          <ProviderMethod
            label="OpenAI subscription (Codex)"
            status={piAuthLabel(providers?.piOpenAISubscription)}
            instruction="Run `pi`, enter `/login`, then choose ChatGPT Plus/Pro (Codex)."
            onCopy={copy}
          />
          <ProviderMethod
            label="OpenAI API key"
            status={piAuthLabel(providers?.piOpenAIKey)}
            instruction="Set `OPENAI_API_KEY` in the environment used to launch Zelio."
            onCopy={copy}
            control={
              canManage ? (
                <ApiKeyControl
                  label="OpenAI API key for Pi"
                  onSave={(key) => saveKey("piOpenAIKey", key)}
                />
              ) : undefined
            }
          />
          <ProviderMethod
            label="DeepSeek API key"
            status={authLabel(providers?.deepseek)}
            instruction="Set `DEEPSEEK_API_KEY` in the environment used to launch Zelio."
            onCopy={copy}
            control={
              canManage ? (
                <ApiKeyControl
                  label="DeepSeek API key"
                  onSave={(key) => saveKey("deepseek", key)}
                />
              ) : undefined
            }
          />
          <ProviderMethod
            label="Google subscription (Gemini CLI)"
            status={piAuthLabel(providers?.googleSubscription)}
            instruction="Run `pi`, enter `/login`, then choose Google Gemini CLI."
            onCopy={copy}
          />
          <ProviderMethod
            label="Google API key"
            status={piAuthLabel(providers?.googleApiKey)}
            instruction="Set `GEMINI_API_KEY` in the environment used to launch Zelio."
            onCopy={copy}
            control={
              canManage ? (
                <ApiKeyControl
                  label="Google API key"
                  onSave={(key) => saveKey("googleApiKey", key)}
                />
              ) : undefined
            }
          />
        </ProviderRow>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3">
        <p className="text-[12px] text-ink-faint">
          Checks read local CLI credentials. They do not test live provider availability.
        </p>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={checking}
          className="rounded-lg border border-line-strong px-3 py-2 text-[12px] font-medium text-ink-soft hover:bg-muted disabled:opacity-50"
        >
          {checking ? "Checking…" : "Check connections"}
        </button>
      </div>
      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[12px] text-danger-ink"
        >
          {error}
        </p>
      )}
    </PageShell>
  );
}

function authLabel(status: ProviderAuthStatus | undefined): string {
  if (!status) return "Not checked";
  if (status.ok) return "Credentials found";
  return status.message?.includes("could not check")
    ? "Check unavailable"
    : "No credentials detected";
}

function methodLabel(status: ProviderAuthStatus | undefined, method: string): string {
  if (!status) return "Not checked";
  if (!status.ok) return authLabel(status);
  return status.method === method ? "Credentials found" : "Other method configured";
}

function piAuthLabel(status: ProviderAuthStatus | undefined): string {
  return status?.ok ? "Credentials found (Pi does not report type)" : authLabel(status);
}

function statusLabel(status: ProviderAuthStatus | null | undefined, installed?: boolean): string {
  if (installed === false) return "Not installed";
  if (installed === true && status == null) return "Installed";
  return authLabel(status ?? undefined);
}

function ProviderRow({
  name,
  subtitle,
  status,
  loading,
  action,
  models,
  onRefresh,
  children,
}: {
  name: string;
  subtitle: string;
  status: string;
  loading: boolean;
  action?: ReactNode;
  /** The harness's model switches, shown inside the box when it is open. */
  models?: ReactNode;
  onRefresh: () => void;
  children: ReactNode;
}) {
  return (
    <details className="group rounded-xl border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-4 px-5 py-4 [&::-webkit-details-marker]:hidden">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-ink-soft">
          <Code2 className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-ink">{name}</span>
          <span className="mt-0.5 block text-[12px] text-ink-faint">{subtitle}</span>
        </span>
        <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-[10px] font-semibold text-ink-soft">
          {loading ? "Checking…" : status}
        </span>
        {action}
        <ChevronDown className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t border-line px-5 py-4">
        {models}
        <div className="flex flex-col divide-y divide-line">{children}</div>
        <button
          type="button"
          onClick={onRefresh}
          className="mt-3 text-[11px] font-medium text-ink-faint hover:text-ink"
        >
          Refresh status
        </button>
      </div>
    </details>
  );
}

function ProviderMethod({
  label,
  status,
  instruction,
  onCopy,
  control,
}: {
  label: string;
  status: string;
  instruction: string;
  onCopy: (command: string) => void;
  /** Replaces the instruction and Copy button on a row that can sign in or save a key. */
  control?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 py-3">
      <span className="min-w-48 flex-1 text-[12.5px] font-medium text-ink">{label}</span>
      <span className="text-[11px] text-ink-faint">{status}</span>
      {control ?? (
        <>
          <p className="basis-full text-[11px] leading-relaxed text-ink-faint">{instruction}</p>
          <button
            type="button"
            onClick={() => onCopy(instruction)}
            className="rounded-md border border-line px-2.5 py-1.5 text-[11px] font-medium text-ink-soft hover:bg-muted"
          >
            Copy instructions
          </button>
        </>
      )}
    </div>
  );
}

/**
 * Starts the CLI's own login. The row waits until the status refresh reports it
 * signed in; a login that ended without a sign-in shows the CLI's message.
 */
function SignInControl({
  run,
  signedIn,
  onStart,
}: {
  run: SignInState | undefined;
  signedIn: boolean;
  onStart: () => void;
}) {
  if (run?.state === "running" && !signedIn) {
    return (
      <span role="status" className="text-[11px] font-medium text-ink-soft">
        Waiting for sign-in
      </span>
    );
  }
  const failed = run?.state === "failed" && !signedIn;
  return (
    <>
      {failed && (
        <p role="alert" className="basis-full text-[11px] leading-relaxed text-danger-ink">
          {run?.message}
        </p>
      )}
      <button
        type="button"
        onClick={onStart}
        className="rounded-md border border-line px-2.5 py-1.5 text-[11px] font-medium text-ink-soft hover:bg-muted"
      >
        {failed ? "Try again" : "Sign in"}
      </button>
    </>
  );
}

/**
 * Saves a key into the store the provider's own check reads. The field clears
 * once the key is saved, and the page never shows the key again.
 */
function ApiKeyControl({
  label,
  onSave,
}: {
  label: string;
  onSave: (key: string) => Promise<void>;
}) {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave(key.trim());
      setKey("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the key");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="flex min-w-64 flex-1 flex-wrap items-center gap-2">
      <input
        type="password"
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        placeholder="Paste API key"
        value={key}
        onChange={(event) => setKey(event.target.value)}
        className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-[11px] text-ink"
      />
      <button
        type="submit"
        disabled={saving || !key.trim()}
        className="rounded-md border border-line px-2.5 py-1.5 text-[11px] font-medium text-ink-soft hover:bg-muted disabled:opacity-50"
      >
        {saving ? "Saving…" : "Save"}
      </button>
      {error && (
        <p role="alert" className="basis-full text-[11px] leading-relaxed text-danger-ink">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * The Zelio Cloud account this board is signed in as, read from /api/account.
 * `undefined` is "not read yet"; null is signed out (or a phone, never told).
 */
export function ProfilePage({ account }: { account: CloudAccount | null | undefined }) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const shared = Boolean(account && (account.name || account.email || account.avatarUrl));
  const title = account ? (account.name ?? account.email ?? "Zelio Cloud account") : null;
  return (
    <PageShell
      eyebrow="Profile"
      title="Profile"
      description="The Zelio Cloud account this board is signed in as."
    >
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="rounded-2xl border border-line bg-surface p-6" data-profile-account>
          <div className="flex items-center gap-4">
            <ProfileAvatar
              avatarUrl={account?.avatarUrl}
              className="size-14 rounded-2xl text-[22px]"
            />
            <div className="min-w-0">
              <p className="truncate text-[15px] font-semibold text-ink">
                {account === undefined
                  ? "Loading account…"
                  : (title ?? "Not signed in to Zelio Cloud")}
              </p>
              {account?.email && account.email !== title && (
                <p className="mt-0.5 truncate text-[12.5px] text-ink-faint">{account.email}</p>
              )}
            </div>
          </div>

          {account && (
            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <ReadOnlyField label="Name" value={account.name ?? "Not shared"} />
              <ReadOnlyField label="Email" value={account.email ?? "Not shared"} />
              <ReadOnlyField label="Time zone" value={timeZone} />
            </div>
          )}

          {account === null && (
            <p className="mt-6 rounded-lg bg-sunken px-3 py-2.5 text-[12px] leading-relaxed text-ink-faint">
              Run <code>zelio login</code> in a terminal to sign in. This page updates when you come
              back to it.
            </p>
          )}
          {account && !shared && (
            <p className="mt-6 rounded-lg bg-sunken px-3 py-2.5 text-[12px] leading-relaxed text-ink-faint">
              This sign-in did not share a name, email or picture. Run <code>zelio logout</code>,
              then <code>zelio</code>, to sign in again and share them.
            </p>
          )}
        </div>
      </div>
    </PageShell>
  );
}

export function WorkflowsPage({
  workflows,
  onEdit,
}: {
  workflows: Partial<Record<WorkflowStage, StageWorkflow>>;
  onEdit: (stage: WorkflowStage) => void;
}) {
  return (
    <PageShell
      eyebrow="Workflows"
      title="Agent workflows"
      description="Standing instructions the board gives a run before it starts. The ticket still carries the work; this is how you expect it done."
    >
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="space-y-4">
          {(Object.keys(WORKFLOW_STAGES) as WorkflowStage[]).map((stage) => {
            const stageWorkflow = workflows[stage] ?? emptyWorkflow();
            const custom = hasWorkflow(stageWorkflow);
            const runsChecks = STAGE_CHECKS[stage];
            return (
              <section
                key={stage}
                className="rounded-2xl border border-line bg-surface p-5"
                data-workflow-card={stage}
              >
                <div className="flex items-start gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-picked">
                    <NotebookPen className="size-4 text-ink-soft" strokeWidth={1.8} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="text-[14px] font-semibold text-ink">
                        {WORKFLOW_STAGES[stage]}
                      </h2>
                      <span className="rounded-full border border-line px-2 py-0.5 text-[10.5px] font-medium text-ink-faint">
                        {runsChecks ? "developer" : "reviewer"}
                      </span>
                      {!custom && (
                        <span className="rounded-full bg-picked px-2 py-0.5 text-[10.5px] font-medium text-ink-faint">
                          Board defaults
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
                      {runsChecks
                        ? "Every run started from this column reads it: a first start, a retry, an unblock, a send-back, or a mention of the developer."
                        : "Every reviewer run reads it: a mention of the reviewer on a card in Review."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onEdit(stage)}
                    className="shrink-0 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink hover:bg-muted"
                  >
                    {custom ? "Edit workflow" : "Set up workflow"}
                  </button>
                </div>

                {!custom ? (
                  <div className="mt-5 rounded-xl border border-dashed border-line-strong bg-sunken px-4 py-5">
                    <p className="text-[12.5px] leading-relaxed text-ink-soft">
                      {runsChecks
                        ? "No standing instructions yet. The agent follows repository instructions, ticket acceptance, and the board's own rules. Add optional checks and habits you usually repeat."
                        : "No review habits yet. The reviewer reads the diff and comments under the board's own rules. Say what counts as a bug worth reporting, and what to leave alone."}
                    </p>
                  </div>
                ) : (
                  <div className="mt-5 space-y-4">
                    {runsChecks && (
                      <div>
                        <p className="text-[10.5px] font-bold tracking-[0.08em] text-ink-faint uppercase">
                          Additional checks
                        </p>
                        {stageWorkflow.checks.length > 0 ? (
                          <ul className="mt-1.5 space-y-1">
                            {stageWorkflow.checks.map((item) => (
                              <li
                                key={`${item.label}-${item.command}`}
                                className="flex items-baseline gap-2"
                              >
                                <span className="min-w-16 text-[12px] font-medium text-ink-soft">
                                  {item.label}
                                </span>
                                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11.5px] text-ink">
                                  {item.command}
                                </code>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-1 text-[12px] text-ink-faint">None configured.</p>
                        )}
                        <p className="mt-1.5 text-[11.5px] leading-snug text-ink-faint">
                          Optional extras, such as security scans or external checks. Baseline
                          verification comes from repository instructions; task-specific
                          verification comes from ticket acceptance.
                        </p>
                      </div>
                    )}

                    {stageWorkflow.notes.trim() && (
                      <div>
                        <p className="text-[10.5px] font-bold tracking-[0.08em] text-ink-faint uppercase">
                          {runsChecks ? "How I work" : "How I review"}
                        </p>
                        <p className="mt-1 whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-soft">
                          {stageWorkflow.notes}
                        </p>
                      </div>
                    )}

                    {stageWorkflow.askFirst.length > 0 && (
                      <div>
                        <p className="text-[10.5px] font-bold tracking-[0.08em] text-ink-faint uppercase">
                          Stop and ask when
                        </p>
                        <ul className="mt-1 space-y-1">
                          {stageWorkflow.askFirst.map((line) => (
                            <li key={line} className="text-[12.5px] leading-snug text-ink-soft">
                              {line}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>

        <aside className="space-y-4">
          <section className="rounded-2xl border border-line bg-surface p-5">
            <h2 className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
              <ShieldCheck className="size-4 text-ink-soft" strokeWidth={1.8} />
              Board rules
            </h2>
            <ul className="mt-3 space-y-2">
              {[
                "Status is reported only with the ticket's own token.",
                "One ticket, one worktree. Never push to main.",
                "Open a pull request and stop. A person merges.",
              ].map((rule) => (
                <li
                  key={rule}
                  className="flex items-start gap-2 text-[12px] leading-snug text-ink-soft"
                >
                  <Check className="mt-0.5 size-3.5 shrink-0 text-ink-faint" />
                  {rule}
                </li>
              ))}
            </ul>
            <p className="mt-3 border-t border-line pt-3 text-[11.5px] leading-relaxed text-ink-faint">
              A workflow changes how the work is done. These always apply.
            </p>
          </section>

          <section className="rounded-2xl border border-line bg-surface p-5">
            <h2 className="text-[13px] font-semibold text-ink">When it applies</h2>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
              The planner reads it before drafting, but acceptance is not limited to configured
              checks. Each run snapshots the workflow, so editing it later does not rewrite what an
              earlier run was told.
            </p>
          </section>
        </aside>
      </div>
    </PageShell>
  );
}

/**
 * A role can use discovered models or a custom id when discovery is unavailable.
 */
function AgentRoleForm({
  api,
  profile,
  draft,
  effectiveHarness,
  onChange,
  error,
  saved,
  planner,
}: {
  api: ReturnType<typeof createApi>;
  profile: AgentProfile;
  draft: AgentDraft;
  effectiveHarness: string;
  onChange: (patch: Partial<AgentDraft>) => void;
  error?: string;
  saved: boolean;
  /** The planner's harness and model, which the reviewer runs on. */
  planner: { harness: string; model: string };
}) {
  const [promptOpen, setPromptOpen] = useState(Boolean(draft.extraPrompt));
  const developer = profile.name === "developer";
  // Only the developer has its own setup; the reviewer, lead and watchdog run
  // on the planner's harness, model and effort from New task.
  const resolvedHarness = developer ? draft.harness.trim() || effectiveHarness : planner.harness;
  const resolvedModel = developer ? draft.model.trim() : planner.model;
  const { models, modelError, discovering } = useAgentModels(api, resolvedHarness);
  const hint = discovering
    ? "Loading models…"
    : modelError
      ? "Model discovery is unavailable; enter an id."
      : "";
  return (
    <section
      className="rounded-2xl border border-brand/20 bg-brand-soft/35 p-4 sm:p-5"
      data-agent-card={profile.name}
    >
      <div className="mb-4 flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-soft-ink">
            {developer ? <Code2 className="size-5" /> : <ShieldCheck className="size-5" />}
          </span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-ink">
              {developer ? "Developer" : "Reviewer"}
            </h2>
            <p className="mt-0.5 text-[12px] leading-snug text-ink-soft">
              {developer
                ? "Builds, implements, and updates changes."
                : "Reviews changes, checks quality, and catches issues."}
            </p>
          </div>
        </div>
        <span
          data-run-harness={resolvedHarness}
          className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] text-ink-soft"
        >
          <span className="shrink-0 text-ink-faint">{developer ? "Runs as" : "Planner setup"}</span>
          <HarnessIcon harness={resolvedHarness} className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate font-medium text-ink">
            {harnessLabel(resolvedHarness)}
          </span>
          {resolvedModel && (
            <>
              <span className="text-ink-faint">·</span>
              <ModelIcon model={resolvedModel} className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate font-mono text-ink">{resolvedModel}</span>
            </>
          )}
        </span>
      </div>
      {developer ? (
        <AgentFields
          name={profile.name}
          draft={draft}
          effectiveHarness={effectiveHarness}
          onChange={onChange}
          models={models}
          modelHint={hint}
        />
      ) : (
        <p className="text-[12px] leading-snug text-ink-soft" data-reviewer-planner-note="">
          Runs on the planner's harness, model and effort, picked in New task. The lead and watchdog
          use the same setup.
        </p>
      )}
      <div className="mt-4 border-t border-brand/15 pt-3">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            aria-expanded={promptOpen}
            onClick={() => setPromptOpen((open) => !open)}
            className="flex min-w-0 items-center gap-2 text-left text-[12px] font-medium text-ink-soft"
          >
            <ChevronDown
              className={cn("size-3.5 transition-transform", promptOpen && "rotate-180")}
            />
            <FileText className="size-4 text-ink-faint" />
            <span>
              System prompt <span className="font-normal text-ink-faint">(optional)</span>
            </span>
          </button>
          {!promptOpen && (
            <button
              type="button"
              onClick={() => setPromptOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-[11.5px] font-medium text-ink-soft hover:bg-muted"
            >
              <Plus className="size-3.5" />
              Add prompt
            </button>
          )}
        </div>
        {promptOpen && (
          <div className="mt-2">
            <textarea
              aria-label={`${profile.name} extra prompt`}
              value={draft.extraPrompt}
              onChange={(event) => onChange({ extraPrompt: event.target.value })}
              rows={3}
              placeholder="Add instructions after the built-in system prompt."
              className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 text-[12px] text-ink placeholder:text-ink-faint"
            />
            <p className="mt-1 text-[10.5px] text-ink-faint">
              Appended after the built-in instructions.
            </p>
          </div>
        )}
      </div>
      {error && (
        <p
          role="alert"
          data-agent-error={profile.name}
          className="mt-3 text-[12px] text-danger-ink"
        >
          {profile.name}: {error}
        </p>
      )}
      {saved && (
        <p role="status" className="mt-3 text-[12px] text-success-ink">
          {profile.name} saved
        </p>
      )}
    </section>
  );
}
function harnessLabel(harness: string) {
  return harness === "claude"
    ? "Claude Code"
    : harness === "codex"
      ? "Codex"
      : harness === "pi"
        ? "Pi"
        : harness;
}

export function AgentEditor({
  api,
  profiles,
  settings,
  onSettings,
  effectiveHarness,
  onSave,
  onClose,
}: {
  api: ReturnType<typeof createApi>;
  profiles: AgentProfile[];
  settings: BoardSettings | null;
  onSettings: (settings: BoardSettings) => void;
  effectiveHarness: string;
  onSave: (name: string, patch: ProfilePatch) => Promise<AgentProfile>;
  onClose: () => void;
}) {
  const roles = profiles.filter(
    (profile) => profile.name === "developer" || profile.name === "reviewer",
  );
  const [plannerChoiceSaving, setPlannerChoiceSaving] = useState(false);
  const [plannerChoiceError, setPlannerChoiceError] = useState<string | null>(null);
  const plannerChoiceEnabled = settings?.plannerChoiceEnabled ?? true;

  // The switch saves on its own, like Tests first. It shows the board's value,
  // so a failed save leaves it where the board says it is.
  const togglePlannerChoice = async () => {
    if (plannerChoiceSaving || settings === null) return;
    setPlannerChoiceSaving(true);
    setPlannerChoiceError(null);
    try {
      onSettings(await api.saveSettings({ plannerChoiceEnabled: !plannerChoiceEnabled }));
    } catch (cause) {
      setPlannerChoiceError(
        cause instanceof Error ? cause.message : "Could not save the planner choice",
      );
    } finally {
      setPlannerChoiceSaving(false);
    }
  };
  const [drafts, setDrafts] = useState(
    () =>
      Object.fromEntries(
        roles.map((profile) => [
          profile.name,
          {
            model: profile.model,
            harness: profile.harness,
            thinking: profile.thinking,
            extraPrompt: profile.extraPrompt,
          },
        ]),
      ) as Record<string, AgentDraft>,
  );
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string[]>([]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setErrors({});
    setSaved([]);
    const failures: Record<string, string> = {};
    const successes: string[] = [];
    for (const profile of roles) {
      const draft = drafts[profile.name]!;
      if (
        draft.model === profile.model &&
        draft.harness === profile.harness &&
        draft.thinking === profile.thinking &&
        draft.extraPrompt === profile.extraPrompt
      )
        continue;
      try {
        const result = await onSave(profile.name, draft);
        setDrafts((current) => ({
          ...current,
          [profile.name]: {
            model: result.model,
            harness: result.harness,
            thinking: result.thinking,
            extraPrompt: result.extraPrompt,
          },
        }));
        successes.push(profile.name);
      } catch (cause) {
        failures[profile.name] =
          cause instanceof Error ? cause.message : "Could not save this profile";
      }
    }
    setSaved(successes);
    setErrors(failures);
    setSaving(false);
    if (Object.keys(failures).length === 0) onClose();
  };

  return (
    <Drawer
      open
      direction="right"
      handleOnly
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent className="data-[vaul-drawer-direction=right]:w-[700px] data-[vaul-drawer-direction=right]:max-w-[94vw]">
        <div className="flex min-h-0 flex-1 flex-col" data-agents-editor="">
          <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 pt-4 pb-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-soft-ink">
              <Layers3 className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <DrawerTitle className="text-[18px] font-semibold">Edit agents</DrawerTitle>
              <DrawerDescription className="mt-0.5 text-[12px] leading-snug">
                Configure the developer and reviewer agents for this board.
              </DrawerDescription>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close agents editor"
              className="grid size-8 place-items-center rounded-full text-ink-faint hover:bg-picked hover:text-ink"
            >
              <X className="size-4" />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <div className="space-y-4">
              <section
                className="rounded-2xl border border-line bg-surface p-5"
                data-agents-planner-choice=""
              >
                <h2 className="text-[14px] font-semibold text-ink">Planner choice</h2>
                <p className="mt-1 text-[12.5px] text-ink-soft">
                  New developer runs use the model the planner picked for each ticket. Off, every
                  run uses the developer agent below.
                </p>
                <label className="mt-4 flex items-center justify-between gap-4">
                  <span className="text-[12.5px] text-ink-soft">Use the planner's choice</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={plannerChoiceEnabled}
                    aria-label="Planner choice"
                    disabled={plannerChoiceSaving || settings === null}
                    onClick={() => void togglePlannerChoice()}
                    className={cn(
                      "relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-40",
                      plannerChoiceEnabled ? "bg-ink" : "bg-line-strong",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-0.5 left-0.5 size-5 rounded-full bg-canvas shadow-sm transition-transform",
                        plannerChoiceEnabled && "translate-x-4",
                      )}
                    />
                  </button>
                </label>
                {plannerChoiceError && (
                  <p role="alert" className="mt-2 text-[12px] text-danger-ink">
                    {plannerChoiceError}
                  </p>
                )}
              </section>
              {roles.map((profile) => (
                <AgentRoleForm
                  key={profile.name}
                  api={api}
                  profile={profile}
                  draft={drafts[profile.name]!}
                  effectiveHarness={effectiveHarness}
                  onChange={(patch) => {
                    setSaved((current) => current.filter((name) => name !== profile.name));
                    setDrafts((current) => ({
                      ...current,
                      [profile.name]: { ...current[profile.name]!, ...patch },
                    }));
                  }}
                  error={errors[profile.name]}
                  saved={saved.includes(profile.name)}
                  planner={{
                    harness: settings?.plannerHarness?.trim() || effectiveHarness,
                    // A saved model belongs to the saved harness only, as on the server.
                    model: settings?.plannerHarness?.trim()
                      ? (settings.plannerModel?.trim() ?? "")
                      : "",
                  }}
                />
              ))}
            </div>
          </div>
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">
            <span className="mr-auto w-full text-[10.5px] text-ink-faint sm:w-auto">
              New runs only · Ticket overrides still apply.
            </span>
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="shrink-0 rounded-lg border border-line bg-surface px-3.5 py-2 text-[12.5px] font-medium text-ink-soft hover:bg-muted disabled:opacity-30"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || roles.length === 0}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[13px] font-semibold whitespace-nowrap text-white hover:bg-brand-hover disabled:opacity-50"
            >
              {!saving && <Check className="size-4" />}
              {saving ? "Saving…" : "Save changes"}
            </button>
          </footer>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

const THEME_OPTIONS: {
  id: Theme;
  label: string;
  description: string;
  Icon: typeof Sun;
}[] = [
  {
    id: "light",
    label: "Light",
    description: "The board as it has always looked.",
    Icon: Sun,
  },
  {
    id: "dark",
    label: "Dark",
    description: "Low-light colours for a late session.",
    Icon: Moon,
  },
];

export function SettingsPage({
  api,
  settings,
  onSettings,
}: {
  api: ReturnType<typeof createApi>;
  settings: BoardSettings | null;
  onSettings: (settings: BoardSettings) => void;
}) {
  const [theme, setTheme] = useTheme();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (patch: Partial<BoardSettings>) => {
    setSaving(true);
    setError(null);
    try {
      onSettings(await api.saveSettings(patch));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not save settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageShell
      eyebrow="Settings"
      title="Board settings"
      description="Theme, notifications, planner effort, run limits, and the one destructive action that needs a terminal."
    >
      <div className="rounded-xl border border-warning-line bg-warning-soft px-4 py-3 text-[12.5px] text-warning-ink">
        Theme is saved on this device. Planner effort and run limits are saved on the board; the
        notification controls are still a preview.
      </div>

      {error && <p className="mt-3 text-[12px] text-danger-ink">{error}</p>}
      <div className="mt-4 space-y-4">
        <section className="rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[14px] font-semibold text-ink">Tests first</h2>
          <p className="mt-1 text-[12.5px] text-ink-soft">
            Verified tickets write tests first, the board checks they fail and reviews them, then
            the developer implements.
          </p>
          <label className="mt-4 flex items-center justify-between gap-4">
            <span className="text-[12.5px] text-ink-soft">Enable tests first</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings?.testsFirstEnabled ?? false}
              aria-label="Tests first"
              disabled={saving || settings?.testsFirstForcedOff === true}
              onClick={() =>
                void save({ testsFirstEnabled: !(settings?.testsFirstEnabled ?? false) })
              }
              className={cn(
                "relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-40",
                (settings?.testsFirstEnabled ?? false) ? "bg-ink" : "bg-line-strong",
              )}
            >
              <span
                className={cn(
                  "absolute top-0.5 left-0.5 size-5 rounded-full bg-canvas shadow-sm transition-transform",
                  (settings?.testsFirstEnabled ?? false) && "translate-x-4",
                )}
              />
            </button>
          </label>
          {settings?.testsFirstForcedOff && (
            <p className="mt-2 text-[11.5px] text-ink-faint">
              The environment or app configuration forces tests first off.
            </p>
          )}
        </section>
        <section className="rounded-2xl border border-line bg-surface p-5" data-settings-theme="">
          <h2 className="text-[14px] font-semibold text-ink">Theme</h2>
          <p className="mt-1 text-[12.5px] text-ink-soft">
            Pick the palette this browser uses. It is remembered after a reload.
          </p>
          <div className="mt-4 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Theme">
            {THEME_OPTIONS.map(({ id, label, description, Icon }) => {
              const selected = theme === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-theme-option={id}
                  onClick={() => setTheme(id)}
                  className={cn(
                    "flex items-start gap-3 rounded-xl border px-4 py-3 text-left transition-colors",
                    selected
                      ? "border-brand bg-brand-soft text-brand-soft-ink"
                      : "border-line bg-surface text-ink hover:bg-muted",
                  )}
                >
                  <Icon className="mt-0.5 size-4 shrink-0" strokeWidth={1.8} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold">{label}</span>
                    <span
                      className={cn(
                        "mt-0.5 block text-[11.5px] leading-snug",
                        selected ? "text-brand-soft-ink/80" : "text-ink-faint",
                      )}
                    >
                      {description}
                    </span>
                  </span>
                  {selected && <Check className="mt-0.5 size-4 shrink-0" strokeWidth={2.4} />}
                </button>
              );
            })}
          </div>
        </section>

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

        <section className="rounded-2xl border border-line bg-surface p-5" data-settings-planner="">
          <h2 className="text-[14px] font-semibold text-ink">Planner</h2>
          <p className="mt-1 text-[12.5px] text-ink-soft">
            The default effort for planning turns. A new-task capture can override it for that
            description without changing this.
          </p>
          <label className="mt-4 flex items-center justify-between gap-4">
            <span className="text-[12.5px] text-ink-soft">Thinking</span>
            <select
              value={settings?.plannerThinking ?? "high"}
              disabled={saving}
              onChange={(event) =>
                void save({
                  plannerThinking: event.currentTarget.value as BoardSettings["plannerThinking"],
                })
              }
              aria-label="Planner thinking"
              className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12.5px] font-medium text-ink disabled:opacity-40"
            >
              {THINKING_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {thinkingLabel(level)}
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className="rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[14px] font-semibold text-ink">Agent runs</h2>
          <p className="mt-1 text-[12.5px] text-ink-soft">
            Board-wide. Applies to the next allocation; agents already running are not stopped.
          </p>
          <label className="mt-4 flex items-center justify-between gap-4">
            <span className="text-[12.5px] text-ink-soft">Concurrent runs</span>
            <select
              value={settings?.maxAgents ?? 2}
              disabled={saving}
              onChange={(event) => void save({ maxAgents: Number(event.currentTarget.value) })}
              aria-label="Concurrent runs"
              className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12.5px] font-medium text-ink disabled:opacity-40"
            >
              {[2, 3, 4, 5, 6].map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </label>
          <dl className="mt-4 divide-y divide-line">
            {[
              ["Harness", "pi"],
              ["Retry a stalled run", "Once, in the same worktree"],
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-4 py-2.5">
                <dt className="text-[12.5px] text-ink-soft">{label}</dt>
                <dd className="text-[12.5px] font-medium text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="rounded-2xl border border-danger-line bg-danger-soft p-5">
          <h2 className="text-[14px] font-semibold text-danger-ink">Danger zone</h2>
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
              className="cursor-not-allowed rounded-lg border border-danger-line bg-surface px-3 py-1.5 text-[12.5px] font-medium text-danger-ink opacity-60"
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
        className="mt-1 w-full rounded-lg border border-line bg-sunken px-3 py-2 text-[12.5px] text-ink outline-none"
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
          on ? "bg-ink" : "bg-line-strong",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 size-5 rounded-full bg-canvas shadow-sm transition-transform",
            on && "translate-x-4",
          )}
        />
      </button>
    </div>
  );
}
