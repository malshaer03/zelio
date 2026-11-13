import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import {
  Blocks,
  Bot,
  ChartNoAxesColumnIncreasing,
  Check,
  ChevronDown,
  FolderGit2,
  GitPullRequest,
  LayoutGrid,
  List,
  Moon,
  NotebookPen,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Star,
  Sun,
  Terminal,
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
  ProfilePatch,
  RepoEntry,
  RepoStatus,
  WorkflowSuggestion,
  createApi,
} from "../lib/api";
import { THINKING_LEVELS } from "../../run/thinking.js";
import { useBoardMode } from "../lib/board-mode";
import { useTheme, type Theme } from "../lib/theme";
import { cn, formatRunCost } from "../lib/utils";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "./ui/drawer";

/** The level's id is what saves; the label and dot are only the closed state. */
function thinkingLabel(level: string): string {
  return level.charAt(0).toUpperCase() + level.slice(1);
}

const THINKING_DOT: Record<string, string> = {
  off: "bg-ink-faint",
  minimal: "bg-[#38bdf8]",
  low: "bg-[#22c55e]",
  medium: "bg-[#eab308]",
  high: "bg-[#ef4444]",
  xhigh: "bg-[#f97316]",
  max: "bg-[#a855f7]",
};

/** The three fields a run inherits from its profile. */
type AgentDraft = Pick<AgentProfile, "harness" | "model" | "thinking">;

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
 * Harness, model and thinking, shared by the Agents page card and the board's
 * In Progress editor. The extra prompt stays on the card: it is not part of
 * what the column menu edits.
 */
function AgentFields({
  name,
  draft,
  effectiveHarness,
  effectiveModel,
  onChange,
  harnessRef,
  models,
  modelHint,
}: {
  name: string;
  draft: AgentDraft;
  effectiveHarness: string;
  effectiveModel: string;
  onChange: (patch: Partial<AgentDraft>) => void;
  harnessRef?: RefObject<HTMLInputElement | null>;
  models: string[];
  modelHint: string;
}) {
  const [customModel, setCustomModel] = useState(false);
  const [customHarness, setCustomHarness] = useState(false);
  const standardHarnesses = ["pi", "codex"];
  const shownHarness = draft.harness || effectiveHarness;
  const shownModel = draft.model || (shownHarness === effectiveHarness ? effectiveModel : "");
  const inheritedModel = shownHarness === effectiveHarness ? effectiveModel : "";
  const knownHarness = standardHarnesses.includes(shownHarness);
  const knownModel =
    models.includes(shownModel) || (inheritedModel !== "" && shownModel === inheritedModel);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
            Harness
          </span>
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
            className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[12.5px] text-ink"
          >
            <option value="__default__">Use setup default ({effectiveHarness})</option>
            {standardHarnesses.map((harness) => (
              <option key={harness} value={harness}>
                {harness}
              </option>
            ))}
            {!knownHarness && shownHarness && (
              <option value={shownHarness}>{shownHarness} (saved custom)</option>
            )}
            <option value="__custom__">Custom command…</option>
          </select>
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
          <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
            Model
          </span>
          <select
            value={
              customModel || (draft.model && !knownModel)
                ? "__custom__"
                : draft.model
                  ? draft.model
                  : inheritedModel
                    ? "__setup_default__"
                    : ""
            }
            onChange={(event) => {
              if (event.target.value === "__custom__") {
                setCustomModel(true);
                onChange({ model: "" });
              } else if (event.target.value === "__setup_default__" || event.target.value === "") {
                setCustomModel(false);
                onChange({ model: "" });
              } else {
                setCustomModel(false);
                onChange({ model: event.target.value });
              }
            }}
            aria-label={`${name} model`}
            className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[12.5px] text-ink"
          >
            {!inheritedModel && <option value="">Harness default</option>}
            {inheritedModel && (
              <option value="__setup_default__">Use setup default ({inheritedModel})</option>
            )}
            {models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
            {inheritedModel && !models.includes(inheritedModel) && (
              <option value={inheritedModel}>{inheritedModel} (setup default)</option>
            )}
            {shownModel && !knownModel && (
              <option value={shownModel}>{shownModel} (saved custom)</option>
            )}
            <option value="__custom__">Custom model id…</option>
          </select>
          {(customModel || (shownModel !== "" && !knownModel)) && (
            <input
              value={customModel ? draft.model : draft.model || shownModel}
              onChange={(event) => onChange({ model: event.target.value })}
              placeholder="Model id"
              aria-label={`${name} custom model`}
              className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[12.5px] text-ink"
            />
          )}
          <p className="mt-1.5 truncate text-[11px] leading-snug text-ink-faint" title={modelHint}>
            {modelHint}
          </p>
        </label>
      </div>

      <label className="mt-4 block min-w-0">
        <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
          Thinking level
        </span>
        <span className="relative mt-1.5 block">
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute top-1/2 left-3 size-2 -translate-y-1/2 rounded-full",
              THINKING_DOT[draft.thinking] ?? "bg-ink-faint",
            )}
          />
          <select
            value={draft.thinking}
            onChange={(event) =>
              onChange({ thinking: event.target.value as AgentProfile["thinking"] })
            }
            aria-label={`${name} thinking`}
            className="w-full appearance-none rounded-lg border border-line bg-surface py-2 pr-9 pl-8 text-[12.5px] text-ink outline-none focus:border-line-strong"
          >
            {THINKING_LEVELS.map((level) => (
              <option key={level} value={level}>
                {thinkingLabel(level)}
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden
            className="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 text-ink-faint"
          />
        </span>
      </label>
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
  onOpenBoard,
  onAddRepo,
  onPickRepo,
  onRemoveRepo,
}: {
  repo: RepoStatus | null;
  /** The board's own folder. */
  home: { name: string; root: string };
  /** Repos added to this board, in the order the server lists them. */
  added: RepoEntry[];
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
  home: { name: string; root: string };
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
        <li className={rowClass}>
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-soft-ink">
            <FolderGit2 className="size-4" strokeWidth={1.8} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-semibold text-ink">{home.name}</span>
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
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-ink-soft">
                  <Icon className="size-5" strokeWidth={1.8} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px] font-semibold text-ink">{item.name}</h2>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-ink-soft">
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
            <span className="grid size-14 place-items-center rounded-2xl bg-brand-soft text-[22px] font-bold text-brand-soft-ink">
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

          <p className="mt-6 rounded-lg bg-sunken px-3 py-2.5 text-[12px] leading-relaxed text-ink-faint">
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

export function WorkflowsPage({
  workflows,
  suggestions,
  onApply,
  onDismiss,
  onEdit,
}: {
  workflows: Partial<Record<WorkflowStage, StageWorkflow>>;
  suggestions: WorkflowSuggestion[];
  onApply: (suggestion: WorkflowSuggestion) => Promise<void>;
  onDismiss: (suggestion: WorkflowSuggestion) => Promise<void>;
  onEdit: (stage: WorkflowStage) => void;
}) {
  // Suggestions are written from developer runs, so they read and edit the In
  // Progress notes only.
  const inProgress = workflows.in_progress ?? emptyWorkflow();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (
    suggestion: WorkflowSuggestion,
    action: (suggestion: WorkflowSuggestion) => Promise<void>,
  ) => {
    setBusy(suggestion.id);
    setError(null);
    try {
      await action(suggestion);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not update that suggestion");
    } finally {
      setBusy(null);
    }
  };

  return (
    <PageShell
      eyebrow="Workflows"
      title="Agent workflows"
      description="Standing instructions the board gives a run before it starts. The ticket still carries the work; this is how you expect it done."
    >
      {suggestions.length > 0 && (
        <section className="mb-4 rounded-2xl border border-line bg-surface p-5" data-suggestions="">
          <h2 className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
            <Sparkles className="size-4 text-ink-soft" strokeWidth={1.8} />
            Manager suggestions
          </h2>
          <p className="mt-1.5 text-[12px] leading-relaxed text-ink-soft">
            Read from finished runs that showed waste. Nothing changes until you apply one; the
            checks and stop-and-ask rules are untouched.
          </p>

          {suggestions.map((suggestion) => (
            <article
              key={suggestion.id}
              className="mt-4 rounded-xl border border-line bg-sunken p-4"
              data-suggestion={suggestion.id}
            >
              <p className="text-[11px] font-medium text-ink-faint">
                From {suggestion.ticket_id} · {new Date(suggestion.created_at).toLocaleString()}
              </p>
              {suggestion.evidence.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {suggestion.evidence.map((line, index) => (
                    <li
                      key={`${suggestion.id}-${index}`}
                      className="text-[11.5px] leading-snug text-ink-faint"
                    >
                      · {line}
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <div>
                  <p className="text-[10.5px] font-bold tracking-[0.08em] text-ink-faint uppercase">
                    Current notes
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed text-ink-faint">
                    {inProgress.notes.trim() || "Empty."}
                  </p>
                </div>
                <div>
                  <p className="text-[10.5px] font-bold tracking-[0.08em] text-ink-faint uppercase">
                    Proposed
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed text-ink">
                    {suggestion.notes}
                  </p>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void act(suggestion, onApply)}
                  className="rounded-lg bg-ink px-3 py-1.5 text-[12.5px] font-medium text-white disabled:opacity-40"
                >
                  {busy === suggestion.id ? "Applying…" : "Apply notes"}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void act(suggestion, onDismiss)}
                  className="rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink-soft hover:bg-muted disabled:opacity-40"
                >
                  Dismiss
                </button>
              </div>
            </article>
          ))}

          {error && <p className="mt-3 text-[12px] text-red-700">{error}</p>}
        </section>
      )}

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
 * One profile's form. The model field is always free text: discovery only adds
 * a datalist. A harness that is missing or broken must not stop a person from
 * typing the model and saving it.
 */
function AgentCard({
  api,
  profile,
  effectiveHarness,
  effectiveModel,
  onSaved,
}: {
  api: ReturnType<typeof createApi>;
  profile: AgentProfile;
  effectiveHarness: string;
  effectiveModel: string;
  onSaved: (profile: AgentProfile) => void;
}) {
  const [draft, setDraft] = useState({
    model: profile.model,
    harness: profile.harness,
    thinking: profile.thinking,
    extraPrompt: profile.extraPrompt,
  });
  const { models, modelError, discovering } = useAgentModels(
    api,
    draft.harness.trim() || effectiveHarness,
  );
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const harnessRef = useRef<HTMLInputElement>(null);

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
      });
      onSaved(saved);
      setStatus("Saved");
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : "Could not save this profile");
    } finally {
      setSaving(false);
    }
  };

  const modelHint = discovering
    ? "Asking the harness for its models…"
    : modelError
      ? "Type a model id instead; saving still works."
      : `${models.length} model${models.length === 1 ? "" : "s"} from the harness. The field stays free text.`;

  return (
    <article
      data-agent-card={profile.name}
      className="flex min-w-0 flex-col rounded-2xl border border-line bg-surface p-5"
    >
      <div className="flex items-center gap-3">
        <h2 className="text-[19px] font-bold tracking-[-0.01em] text-ink">{profile.name}</h2>
        <span className="rounded-full bg-picked px-2.5 py-1 text-[10px] font-semibold tracking-[0.06em] text-ink-soft uppercase">
          {profile.touchesRepo ? "Writes to the repo" : "Read-only"}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => harnessRef.current?.focus()}
            aria-label={`Edit ${profile.name} harness`}
            title="Edit the harness"
            className="inline-flex size-7 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-muted hover:text-ink"
          >
            <Pencil className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            disabled
            aria-label={`Delete ${profile.name}`}
            title="Deleting a profile is not wired up yet"
            className="inline-flex size-7 cursor-not-allowed items-center justify-center rounded-md text-ink-faint opacity-45"
          >
            <Trash2 className="size-4" aria-hidden />
          </button>
        </div>
      </div>

      <div className="mt-5">
        <AgentFields
          name={profile.name}
          draft={draft}
          effectiveHarness={effectiveHarness}
          effectiveModel={effectiveModel}
          onChange={(patch) => setDraft({ ...draft, ...patch })}
          harnessRef={harnessRef}
          models={models}
          modelHint={modelHint}
        />
      </div>

      <label className="mt-4 block min-w-0">
        <span className="text-[10.5px] font-semibold tracking-[0.06em] text-ink-faint uppercase">
          Extra prompt
        </span>
        <textarea
          value={draft.extraPrompt}
          onChange={(event) => setDraft({ ...draft, extraPrompt: event.target.value })}
          rows={3}
          placeholder="Appended after the base prompt, never instead of it."
          aria-label={`${profile.name} extra prompt`}
          className="mt-1.5 max-h-[240px] min-h-[92px] w-full resize-y overflow-y-auto rounded-lg border border-line bg-surface px-3 py-2 text-[12.5px] leading-relaxed text-ink outline-none placeholder:italic placeholder:text-ink-faint focus:border-line-strong"
        />
      </label>

      <div className="mt-auto flex items-center justify-end gap-3 pt-4">
        {status && (
          <span
            role="status"
            className={cn(
              "text-[12px] font-medium",
              status === "Saved" ? "text-success-ink" : "text-danger-ink",
            )}
          >
            {status}
          </span>
        )}
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="rounded-lg bg-ink px-4 py-2 text-[13px] font-semibold text-canvas disabled:opacity-50"
        >
          {saving ? "Saving…" : `Save ${profile.name}`}
        </button>
      </div>
    </article>
  );
}

/**
 * The In Progress column's agent editor. It is the same three fields the
 * developer card owns, opened from the board so changing the harness, model or
 * thinking does not require a trip to the Agents page.
 */
export function AgentEditor({
  api,
  profile,
  effectiveHarness,
  effectiveModel,
  onSave,
  onClose,
}: {
  api: ReturnType<typeof createApi>;
  profile: AgentProfile;
  effectiveHarness?: string;
  effectiveModel?: string;
  /** Resolves with what the server stored; the drawer closes after it. */
  onSave: (patch: ProfilePatch) => Promise<AgentProfile>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<AgentDraft>(() => ({
    model: profile.model,
    harness: profile.harness,
    thinking: profile.thinking,
  }));
  const resolvedEffectiveHarness = effectiveHarness || "pi";
  const resolvedEffectiveModel = effectiveModel || "";
  const resolvedHarness = draft.harness.trim() || resolvedEffectiveHarness;
  const { models, modelError, discovering } = useAgentModels(api, resolvedHarness);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const modelHint = discovering
    ? "Asking the harness for its models…"
    : modelError
      ? "Type a model id instead; saving still works."
      : `${models.length} model${models.length === 1 ? "" : "s"} from the harness. The field stays free text.`;

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await onSave({
        model: draft.model,
        harness: draft.harness,
        thinking: draft.thinking,
      });
      setDraft({ model: saved.model, harness: saved.harness, thinking: saved.thinking });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this profile");
    } finally {
      setSaving(false);
    }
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
      <DrawerContent className="data-[vaul-drawer-direction=right]:w-[520px] data-[vaul-drawer-direction=right]:max-w-[94vw]">
        <div className="flex min-h-0 flex-1 flex-col" data-agent-editor={profile.name}>
          <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 pt-4 pb-3">
            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-picked">
              <Bot className="size-4 text-ink-soft" strokeWidth={1.8} />
            </span>
            <div className="min-w-0 flex-1">
              <DrawerTitle className="text-[15px] font-semibold">{profile.name}</DrawerTitle>
              <DrawerDescription className="mt-0.5 text-[12px] leading-snug">
                The harness, model and thinking In Progress runs.
              </DrawerDescription>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close agent editor"
              className="grid size-8 place-items-center rounded-full text-ink-faint hover:bg-picked hover:text-ink"
            >
              <X className="size-4" />
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <p className="mb-4 text-[12.5px] leading-relaxed text-ink-soft">
              Applies to the next run. A running agent keeps the values it started with.
            </p>
            <AgentFields
              name={profile.name}
              draft={draft}
              effectiveHarness={resolvedEffectiveHarness}
              effectiveModel={resolvedEffectiveModel}
              onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
              models={models}
              modelHint={modelHint}
            />
            {error && (
              <p
                role="alert"
                data-agent-error=""
                className="mt-4 rounded-md border border-danger-line bg-danger-soft px-2.5 py-2 text-[12.5px] text-danger-ink"
              >
                {error}
              </p>
            )}
          </div>

          <footer className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3">
            <span className="mr-auto text-[11.5px] text-ink-faint">
              Permissions stay fixed in code.
            </span>
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-md px-2.5 py-1.5 text-[12.5px] text-ink-soft hover:bg-picked disabled:opacity-30"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="rounded-md bg-ink px-3 py-1.5 text-[13px] font-medium text-canvas disabled:opacity-30"
            >
              {saving ? "Saving…" : "Save agent"}
            </button>
          </footer>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

export function AgentsPage({
  api,
  effectiveHarness = "pi",
  effectiveModel = "",
}: {
  api: ReturnType<typeof createApi>;
  effectiveHarness?: string;
  effectiveModel?: string;
}) {
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .profiles()
      .then((loadedProfiles) => {
        if (!live) return;
        setProfiles(loadedProfiles);
        setLoaded(true);
      })
      .catch((cause: unknown) => {
        if (!live) return;
        setError(
          cause instanceof Error
            ? `Could not load the profiles: ${cause.message}`
            : "Could not load the profiles",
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
          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink-soft disabled:opacity-50"
        >
          {resetting ? "Resetting…" : "Reset to seed"}
        </button>
      </div>

      {error && (
        <p className="mt-3 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[12.5px] text-danger-ink">
          {error}
        </p>
      )}

      {!loaded ? (
        <p className="mt-6 text-[12.5px] text-ink-faint">Loading agents…</p>
      ) : (
        <>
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
                effectiveHarness={effectiveHarness}
                effectiveModel={effectiveModel}
                onSaved={replace}
              />
            ))}
          </div>
        </>
      )}
    </PageShell>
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
              aria-checked={settings?.testsFirstEnabled ?? true}
              aria-label="Tests first"
              disabled={saving || settings?.testsFirstForcedOff === true}
              onClick={() =>
                void save({ testsFirstEnabled: !(settings?.testsFirstEnabled ?? true) })
              }
              className={cn(
                "relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-40",
                (settings?.testsFirstEnabled ?? true) ? "bg-ink" : "bg-line-strong",
              )}
            >
              <span
                className={cn(
                  "absolute top-0.5 left-0.5 size-5 rounded-full bg-canvas shadow-sm transition-transform",
                  (settings?.testsFirstEnabled ?? true) && "translate-x-4",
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
