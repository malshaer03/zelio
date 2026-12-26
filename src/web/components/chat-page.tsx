import { useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  GitFork,
  GitPullRequest,
  MessageSquarePlus,
  Pin,
  PinOff,
  Search,
} from "lucide-react";

import type {
  ChatMessage,
  DraftCard,
  Plan,
  PlanAnswer,
  TurnStatus,
} from "../../orchestrator/types.js";
import type { ThinkingLevel } from "../../run/thinking.js";
import type { RepoStatus, ThreadSummary } from "../lib/api";
import { cn } from "../lib/utils";
import { PlanPanel } from "./plan-panel";
import { PlannerPicker } from "./planner-picker";
import { ThinkingSlider, effortLevelsFor } from "./thinking-slider";

/** Harnesses the chat picker offers; same list New Task and Settings repeat. */
const CHAT_HARNESSES = [
  { id: "pi", label: "Pi" },
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude Code" },
  { id: "opencode", label: "OpenCode" },
] as const;

/**
 * How full this thread's context looks. Zelio stores no per-message token
 * counts for planner turns, so this estimates (~4 chars/token) and says so;
 * the bar is against a nominal 200k window, labelled approximate. When agent
 * sessions land here, real usage from the run replaces the estimate.
 */
function ContextIndicator({ messages }: { messages: ChatMessage[] }) {
  const chars = messages.reduce((sum, message) => sum + message.content.length, 0);
  const tokens = Math.ceil(chars / 4);
  const WINDOW = 200_000;
  const pct = Math.min(100, (tokens / WINDOW) * 100);
  const label = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : `${tokens}`;
  const circumference = 2 * Math.PI * 6.5;
  return (
    <span
      aria-label={`Estimated context: ~${tokens} tokens`}
      title={`Estimated context ~${tokens} tokens of ~${WINDOW.toLocaleString()} (from thread length, ~4 chars/token)`}
      className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-[11.5px] text-ink-faint"
    >
      <svg
        data-context-ring
        viewBox="0 0 16 16"
        className="size-4 shrink-0 -rotate-90"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r="6.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="opacity-25"
        />
        <circle
          cx="8"
          cy="8"
          r="6.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - pct / 100)}
        />
      </svg>
      ~{label} context
    </span>
  );
}

/**
 * Chat mode: planner threads as a full page, not a docked panel.
 *
 * The rail is pi-gui's sidebar grammar — pinned first, then by recency, archived
 * folded away — because that is what makes twenty threads manageable. The main
 * surface is the board's own `PlanPanel`, fluid and keyed by thread, so a switch
 * swaps transcript and draft state atomically and a queued follow-up typed in one
 * thread can never fire into another.
 */

function relativeTime(iso: string): string {
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (seconds < 45) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** One entry in the Pick project dropdown: a repo name, or null for the home folder. */
export interface ChatProjectOption {
  label: string;
  repo: string | null;
}

const NEW_FOLDER = "__new_folder__";

export function ChatPage({
  threads,
  activeThreadId,
  messages,
  plan,
  busy,
  error,
  repo,
  status,
  canWrite,
  onSelectThread,
  onNewThread,
  onThreadMeta,
  onForkThread,
  onSend,
  onConfirm,
  onSavePlan,
  onReset,
  onNavigateBoard,
  harness,
  model,
  models,
  defaultModelLabel,
  thinking,
  onHarnessChange,
  onModelChange,
  onThinkingChange,
  environment,
  onEnvironmentChange,
  projects,
  homeLabel,
  project,
  onProjectChange,
  onNewFolder,
}: {
  threads: ThreadSummary[];
  activeThreadId: string | null;
  messages: PlanPanelProps["messages"];
  plan: Plan | null;
  busy: boolean;
  error: string | null;
  repo: RepoStatus | null;
  status: TurnStatus | null;
  canWrite: boolean;
  onSelectThread: (id: string) => void;
  onNewThread: () => void;
  onForkThread: (id: string) => void;
  onThreadMeta: (
    id: string,
    patch: {
      title?: string;
      pinned?: boolean;
      archived?: boolean;
      environment?: ThreadSummary["environment"];
    },
  ) => void;
  onSend: (text: string, answers?: PlanAnswer[]) => void;
  onConfirm: (cards: { card: DraftCard; checked: boolean }[]) => Promise<void>;
  onSavePlan: (cards: DraftCard[]) => Promise<void>;
  onReset: () => void;
  onNavigateBoard: () => void;
  /** Composer controls: the same persisted choice New Task uses, for now. */
  harness: string;
  model: string;
  models: readonly string[] | undefined;
  defaultModelLabel?: string;
  thinking: ThinkingLevel;
  onHarnessChange: (harness: string) => void;
  onModelChange: (model: string) => void;
  onThinkingChange: (level: ThinkingLevel) => void;
  /** Assumed local until the user picks otherwise; locked once the thread starts. */
  environment: ThreadSummary["environment"];
  onEnvironmentChange: (environment: ThreadSummary["environment"]) => void;
  /** Projects the next thread can act on; the first entry is usually the home folder. */
  projects: ChatProjectOption[];
  /** Label for a thread with no repo (the home folder, or an older thread). */
  homeLabel: string;
  /** Project picked for the next new thread (null = home folder). */
  project: string | null;
  onProjectChange: (repo: string | null) => void;
  /** Picks a folder and adds it as a repo; resolves to its name, or null if cancelled. */
  onNewFolder: (() => Promise<string | null>) | null;
}) {
  const [query, setQuery] = useState("");
  const [railOpen, setRailOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const projectLabel = (thread: ThreadSummary) => thread.repo ?? homeLabel;
  const pendingLabel = projects.find((p) => p.repo === project)?.label ?? project ?? homeLabel;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? threads.filter(
          (t) =>
            t.title.toLowerCase().includes(q) || (t.repo ?? homeLabel).toLowerCase().includes(q),
        )
      : threads;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, query, homeLabel]);

  const active = visible.filter((t) => !t.archived_at);
  const pinned = active.filter((t) => t.pinned);
  // Unpinned threads group under the project they were created for.
  const unpinned = active.filter((t) => !t.pinned);
  const projectGroups: { label: string; items: ThreadSummary[] }[] = [];
  for (const thread of unpinned) {
    const label = projectLabel(thread);
    const group = projectGroups.find((g) => g.label === label);
    if (group) group.items.push(thread);
    else projectGroups.push({ label, items: [thread] });
  }
  const archived = visible.filter((t) => t.archived_at);
  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;

  const row = (thread: ThreadSummary) => {
    const selected = thread.id === activeThreadId;
    const archivedRow = Boolean(thread.archived_at);
    return (
      <li key={thread.id}>
        <div
          className={cn(
            "group flex items-start gap-1 rounded-lg px-2 py-2",
            selected ? "bg-picked" : "hover:bg-muted",
          )}
        >
          <button
            type="button"
            aria-current={selected ? "true" : undefined}
            onClick={() => {
              onSelectThread(thread.id);
              setRailOpen(false);
            }}
            className="min-w-0 flex-1 text-left"
          >
            <span className="flex items-center gap-1.5">
              {thread.pinned && <Pin className="size-3 shrink-0 text-ink-faint" aria-hidden />}
              <span
                className="truncate text-[13px] font-medium text-ink"
                title="Double-click to rename"
                onDoubleClick={() => {
                  setRenaming(thread.id);
                  setRenameDraft(thread.title === "New thread" ? "" : thread.title);
                }}
              >
                {thread.title}
              </span>
            </span>
            <span className="mt-0.5 block text-[11px] text-ink-faint">
              {relativeTime(thread.updated_at)} · {projectLabel(thread)}
              {selected && busy ? " · working" : ""}
            </span>
          </button>
          <span className="flex shrink-0 items-center">
            {thread.pr_url && (
              <a
                href={thread.pr_url}
                target="_blank"
                rel="noreferrer"
                aria-label={`Pull request for thread ${thread.title}`}
                title={thread.pr_url}
                data-thread-pr
                className="rounded p-1 text-ink-faint hover:bg-surface hover:text-ink"
              >
                <GitPullRequest className="size-3.5" />
              </a>
            )}
            <button
              type="button"
              aria-label={`Fork thread ${thread.title}`}
              title="Fork thread"
              onClick={() => onForkThread(thread.id)}
              className="hidden rounded p-1 text-ink-faint hover:bg-surface hover:text-ink group-hover:block"
            >
              <GitFork className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label={`${thread.pinned ? "Unpin" : "Pin"} thread ${thread.title}`}
              title={thread.pinned ? "Unpin" : "Pin"}
              onClick={() => onThreadMeta(thread.id, { pinned: !thread.pinned })}
              className="hidden rounded p-1 text-ink-faint hover:bg-surface hover:text-ink group-hover:block"
            >
              {thread.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
            </button>
            {archivedRow ? (
              <button
                type="button"
                aria-label={`Restore thread ${thread.title}`}
                title="Restore thread"
                onClick={() => onThreadMeta(thread.id, { archived: false })}
                className="hidden rounded p-1 text-ink-faint hover:bg-surface hover:text-ink group-hover:block"
              >
                <ArchiveRestore className="size-3.5" />
              </button>
            ) : (
              <button
                type="button"
                aria-label={`Archive thread ${thread.title}`}
                title="Archive thread"
                onClick={() => onThreadMeta(thread.id, { archived: true })}
                className="hidden rounded p-1 text-ink-faint hover:bg-surface hover:text-ink group-hover:block"
              >
                <Archive className="size-3.5" />
              </button>
            )}
          </span>
        </div>
        {renaming === thread.id && (
          <form
            className="px-2 pb-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (renameDraft.trim()) onThreadMeta(thread.id, { title: renameDraft.trim() });
              setRenaming(null);
            }}
          >
            <input
              autoFocus
              value={renameDraft}
              onChange={(event) => setRenameDraft(event.target.value)}
              onBlur={() => setRenaming(null)}
              aria-label={`Rename thread ${thread.title}`}
              className="h-8 w-full rounded-md border border-line bg-surface px-2 text-[12.5px] text-ink outline-none focus:border-line-strong"
            />
          </form>
        )}
      </li>
    );
  };

  const section = (label: string, items: ThreadSummary[], key?: string) =>
    items.length > 0 ? (
      <section key={key} aria-label={label} className="mt-4 first:mt-0">
        <h3 className="px-2 pb-1 text-[11px] font-bold tracking-wide text-ink-faint uppercase">
          {label}
        </h3>
        <ul className="space-y-0.5">{items.map(row)}</ul>
      </section>
    ) : null;

  // Shared by the rail and the no-thread empty state, so picking a project
  // is possible wherever the New thread button is.
  const projectPicker = () => (
    <label className="block">
      <span className="pb-1 block text-[11px] font-bold tracking-wide text-ink-faint uppercase">
        Pick project
      </span>
      <select
        aria-label="Pick project"
        value={project ?? ""}
        disabled={!canWrite}
        onChange={(event) => {
          if (event.target.value === NEW_FOLDER) {
            void onNewFolder?.();
            return;
          }
          onProjectChange(event.target.value ? event.target.value : null);
        }}
        className="h-9 w-full rounded-lg border border-line bg-surface px-2 text-[13px] text-ink outline-none focus:border-line-strong disabled:opacity-50"
      >
        {projects.length > 0 ? (
          projects.map((option) => (
            <option key={option.label} value={option.repo ?? ""}>
              {option.label}
            </option>
          ))
        ) : (
          <option value="">{homeLabel}</option>
        )}
        {onNewFolder && <option value={NEW_FOLDER}>New folder…</option>}
      </select>
    </label>
  );

  const rail = (
    <div className="flex h-full flex-col">
      <div className="shrink-0 space-y-2 border-b border-line p-3">
        {projectPicker()}
        <button
          type="button"
          onClick={() => {
            onNewThread();
            setRailOpen(false);
          }}
          className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-ink text-[13px] font-semibold text-on-ink transition-opacity hover:opacity-85"
        >
          <MessageSquarePlus className="size-4" />
          New thread
        </button>
        <label className="relative block">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-faint" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search threads"
            aria-label="Search threads"
            className="h-8 w-full rounded-lg border border-line bg-surface pr-2 pl-8 text-[12.5px] text-ink outline-none placeholder:text-ink-faint focus:border-line-strong"
          />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {visible.length === 0 ? (
          <p className="px-2 py-6 text-center text-[12.5px] text-ink-faint">
            {query.trim() ? `No threads match “${query.trim()}”` : "No threads yet."}
          </p>
        ) : (
          <>
            {section("Pinned", pinned)}
            {projectGroups.map((group) => section(group.label, group.items, group.label))}
            {archived.length > 0 && (
              <section aria-label="Archived" className="mt-4">
                <button
                  type="button"
                  aria-expanded={archivedOpen}
                  onClick={() => setArchivedOpen((open) => !open)}
                  className="px-2 pb-1 text-[11px] font-bold tracking-wide text-ink-faint uppercase hover:text-ink"
                >
                  Archived ({archived.length})
                </button>
                {archivedOpen && <ul className="space-y-0.5">{archived.map(row)}</ul>}
              </section>
            )}
          </>
        )}
      </div>
      <p className="shrink-0 border-t border-line px-3 py-2 text-[11px] text-ink-faint">
        Double-click a thread title to rename it.
      </p>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1" data-chat-page="">
      {/* Desktop rail */}
      <aside
        aria-label="Threads"
        className="hidden w-64 shrink-0 border-r border-line bg-surface md:block"
      >
        {rail}
      </aside>

      {/* Mobile rail drawer */}
      {railOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button
            type="button"
            aria-label="Close threads"
            className="absolute inset-0 bg-black/30"
            onClick={() => setRailOpen(false)}
          />
          <aside
            aria-label="Threads"
            className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-line bg-surface shadow-xl"
          >
            {rail}
          </aside>
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 md:hidden">
          <button
            type="button"
            onClick={() => setRailOpen(true)}
            className="rounded-md px-2 py-1 text-[12.5px] font-medium text-ink hover:bg-picked"
          >
            Threads
          </button>
          <button
            type="button"
            onClick={onNavigateBoard}
            className="ml-auto rounded-md px-2 py-1 text-[12.5px] font-medium text-ink-faint hover:bg-picked hover:text-ink"
          >
            Board
          </button>
        </div>

        <div
          role="group"
          aria-label="View"
          className="hidden shrink-0 items-center gap-0.5 self-start px-3 pt-3 md:flex"
        >
          <button
            type="button"
            onClick={onNavigateBoard}
            className="rounded-md px-2.5 py-1 text-[12px] font-semibold text-ink-faint transition-colors hover:text-ink"
          >
            Board
          </button>
          <span
            aria-pressed="true"
            className="rounded-md bg-picked px-2.5 py-1 text-[12px] font-semibold text-ink"
          >
            Chat
          </span>
          {activeThread && (
            <span
              data-active-project=""
              className="ml-1 rounded-md border border-line px-2 py-1 text-[12px] text-ink-faint"
              title="This thread acts on this project folder"
            >
              {projectLabel(activeThread)}
            </span>
          )}
        </div>

        {!canWrite && (
          <p
            role="status"
            className="mx-3 mt-3 shrink-0 rounded-lg border border-line bg-canvas px-3 py-2 text-[12px] text-ink-soft"
          >
            Read-only right now — the board is unreachable, so starting a turn is disabled.
          </p>
        )}

        <div className="min-h-0 flex-1">
          {activeThreadId ? (
            <PlanPanel
              key={activeThreadId}
              fluid
              chatMode
              threadId={activeThreadId}
              title="Chat"
              messages={messages}
              plan={plan}
              busy={busy}
              composerDisabled={!canWrite}
              error={error}
              repo={repo}
              status={status}
              onSend={onSend}
              onConfirm={onConfirm}
              onSavePlan={onSavePlan}
              onReset={onReset}
              controls={
                <>
                  <PlannerPicker
                    ghost
                    subject="Chat"
                    harness={harness}
                    harnesses={CHAT_HARNESSES}
                    onHarnessChange={onHarnessChange}
                    model={model}
                    models={models}
                    defaultModelLabel={defaultModelLabel}
                    onModelChange={onModelChange}
                    disabled={busy || !canWrite}
                  />
                  <ThinkingSlider
                    ghost
                    subject="Chat"
                    value={thinking}
                    levels={effortLevelsFor(harness)}
                    onChange={onThinkingChange}
                    disabled={busy || !canWrite}
                  />
                  <span
                    role="group"
                    aria-label="Environment"
                    title={
                      messages.length > 0
                        ? "Environment is locked once the agent starts — it keeps coding where it started"
                        : "Where the agent runs: this checkout (Local) or a fresh worktree"
                    }
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-md p-0.5"
                  >
                    {(["local", "worktree"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-label={`${mode === "local" ? "Local" : "Worktree"} environment`}
                        aria-pressed={environment === mode}
                        disabled={messages.length > 0 || busy || !canWrite}
                        onClick={() => onEnvironmentChange(mode)}
                        className={`rounded-md px-2 py-1 text-[11.5px] font-semibold capitalize transition-colors disabled:opacity-50 ${
                          environment === mode
                            ? "bg-picked text-ink"
                            : "text-ink-faint hover:text-ink"
                        }`}
                      >
                        {mode === "local" ? "Local" : "Worktree"}
                      </button>
                    ))}
                  </span>
                  <ContextIndicator messages={messages} />
                </>
              }
            />
          ) : (
            <div className="grid h-full place-items-center p-6 text-center">
              <div>
                <p className="text-[14px] font-medium text-ink">No thread selected</p>
                <p className="mt-1 text-[12.5px] text-ink-faint">
                  Start a new thread to talk to the planner — acting on {pendingLabel}.
                </p>
                <div className="mx-auto mt-4 w-full max-w-[260px] space-y-2 text-left">
                  {projectPicker()}
                  <button
                    type="button"
                    onClick={onNewThread}
                    className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-ink px-4 text-[13px] font-semibold text-on-ink hover:opacity-85"
                  >
                    <MessageSquarePlus className="size-4" />
                    New thread
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type PlanPanelProps = React.ComponentProps<typeof PlanPanel>;
