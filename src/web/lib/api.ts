import { PLAN_TURN_CLIENT_WAIT_MS } from "../../limits.js";
import type { AgentProfile } from "../../run/profiles.js";
import type { DiffFile, DiffSummary } from "../../run/diff.js";
import type { PullRequestCheck } from "../../run/pr-checks.js";
import type { Conversation, DraftCard, PlanAnswer, TurnStatus } from "../../orchestrator/types.js";
import type { ActionState, AgentAction, RunStatus } from "../../run/types.js";
import type { StageWorkflow, WorkflowRunSummary, WorkflowStage } from "../../run/workflow.js";
import type { BoardSettings } from "../../run/settings.js";
import type { ThinkingLevel } from "../../run/thinking.js";
import type { TerminalSession } from "../../server/terminal.js";
import type { VoiceStatus } from "../../voice/whisper.js";
import type { KeyId as ProviderKeyId, SignInId, SignInState } from "../../server/provider-auth.js";

export type {
  ActionState,
  TerminalSession,
  AgentAction,
  AgentProfile,
  BoardSettings,
  DiffFile,
  DiffSummary,
  PullRequestCheck,
  RunStatus,
  TurnStatus,
  StageWorkflow,
  WorkflowStage,
  VoiceStatus,
  ProviderKeyId,
  SignInId,
  SignInState,
};

/** The editable half of a profile. Permissions are not a form field. */
/** Reusable agent guidance. Off skills stay listed; the switch is the only gate. */
export interface Skill {
  name: string;
  text: string;
  source: string;
  enabled: boolean;
}

/** What an import of a GitHub file offers to save. Nothing is stored yet. */
export interface SkillDraft {
  name: string;
  text: string;
  source: string;
}

export interface ProfilePatch {
  model?: string;
  harness?: string;
  thinking?: AgentProfile["thinking"];
  extraPrompt?: string;
}

/** What a harness listed, or why it could not. */
export interface AgentModelList {
  harness: string;
  models: string[];
  error: string | null;
  hiddenModels?: string[];
  /** The model the harness runs when given none, when it can be known; null when not. */
  defaultModel?: string | null;
}

/** The machine's harness. Models are not part of setup. */
export interface SetupConfig {
  harness: string;
  completedAt: string | null;
  /** Runtime-resolved harness; present on server responses, never persisted. */
  effectiveHarness?: string;
}

export interface ProviderAuthStatus {
  ok: boolean;
  method?: string;
  message?: string;
}

export interface ProviderStatuses {
  installed: Record<string, boolean>;
  /** Whether each CLI sign-in is running, idle, or ended without signing in. */
  signIns: Record<SignInId, SignInState>;
  claude: ProviderAuthStatus;
  openai: ProviderAuthStatus;
  piOpenAISubscription: ProviderAuthStatus;
  piOpenAIKey: ProviderAuthStatus;
  deepseek: ProviderAuthStatus;
  googleSubscription: ProviderAuthStatus;
  googleApiKey: ProviderAuthStatus;
  /** Whether OpenCode has any provider connected (`opencode auth list`). */
  opencode?: ProviderAuthStatus;
}

export type State =
  | "proposed"
  | "todo"
  | "queued"
  | "in_progress"
  | "blocked"
  | "review"
  | "done"
  | "cancelled"
  | "handed_off";

/** What the person pastes into a terminal to continue a ticket in their own agent. */
export interface HandoffResult {
  ticket: Ticket;
  harness: "claude" | "codex" | "opencode";
  session: string | null;
  worktree: string;
  command: string;
}

/** One chat thread in the sidebar: a panel conversation plus its list facts. */
export interface ThreadSummary {
  id: string;
  title: string;
  pinned: boolean;
  archived_at: string | null;
  environment: "local" | "worktree";
  /** Project repo this thread is dedicated to; null is the home folder. */
  repo: string | null;
  pr_url: string | null;
  created_at: string;
  updated_at: string;
  messages: number;
}

/** Where a ticket's checkout is on this Mac, and the `cd` that takes a person there. */
export interface TicketWorktree {
  path: string;
  branch: string | null;
  command: string;
}

export interface Ticket {
  id: string;
  title: string;
  goal: string;
  out_of_scope: string;
  acceptance: string;
  likely_files: string[];
  /** Facts the planner verified; the run gets them in its brief. */
  context?: string[];
  plan?: string | null;
  /** Commands the board runs after the developer's turn to decide the card is done. */
  verify?: { label: string; command: string }[];
  /** Screenshot paths relative to the repo root; the run gets them in its brief. */
  attachments: string[];
  state: State;
  /** The added repo this card runs in; null or absent is the home repo. */
  repo?: string | null;
  profile: string | null;
  /** The effort the planner chose for this ticket's run, or null for the profile's own. */
  thinking?: ThinkingLevel | null;
  /** The model the card chose for this ticket's run, or null for the profile's own. */
  model?: string | null;
  planner_harness?: string | null;
  /** The ids of the skills the planner chose for this ticket's run. */
  skills?: string[];
  blocker_kind: "decision" | "needs_human" | null;
  /** Where the board says to fix this blocker; "edit_agents" offers the Edit agents button. */
  blocker_action?: "edit_agents" | null;
  blocker_reason: string | null;
  blocker_unblock: string | null;
  /** A quick ticket can sit in Todo while a planner fills its missing fields. */
  quick?: boolean;
  /** Why the last prepare pass failed, or null. */
  prepare_error?: string | null;
  /** The pull request this ticket opened, when the board has seen one. */
  pr_url?: string | null;
  /** Latest live GitHub mergeability observation for a Review card. */
  mergeability?: "mergeable" | "conflicting" | "unknown";
  /**
   * The branch recorded on the ticket when its checkout was made, or null
   * before one exists. The web prints it verbatim: it never derives a name.
   */
  branch?: string | null;
  /** Tickets whose pull requests must merge before the board queues this one. */
  depends_on?: string[];
  /** When the merge watcher saw this ticket's pull request merged, or null. */
  merged_at?: string | null;
  /** Who has the ticket while it is handed off to the person's own agent. */
  handoff?: { harness: string; session: string | null; at: string } | null;
  /** When Complete took the card off the board, or null while it is still shown. */
  archived_at?: string | null;
  /** Included in board snapshots; absent on ticket detail responses. */
  comment_count?: number;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
}

export type MergeMethod = "merge" | "squash" | "rebase";

export interface MergeOptions {
  ready: boolean;
  reason: string | null;
  headSha: string;
  mergeStateStatus: string;
  checksWarning: string | null;
  methods: MergeMethod[];
  defaultMethod: MergeMethod | null;
}

/** What a comment offers beyond its text; mirrors the server's CommentActions. */
export interface CommentActions {
  fixPrompt?: string;
  issue?: { title: string; body: string; url?: string };
}

export interface Comment {
  id: string;
  ticket_id: string;
  type: "comment" | "review" | "decision" | "blocker" | "done" | "system";
  text: string;
  author: string;
  blocker_kind: "decision" | "needs_human" | null;
  created_at: string;
  reply_to?: string | null;
  run_id?: string | null;
  actions?: CommentActions;
}

/**
 * A stored run, as the ticket detail reads it. The live status stream says what
 * a process is doing now; this says what it did, including what it cost.
 */
export interface AgentRunRecord {
  id: string;
  ticket_id: string;
  attempt: number;
  state: "running" | "completed" | "failed" | "cancelled" | "stalled";
  started_at: string;
  ended_at: string | null;
  exit_code: number | null;
  git_status: string | null;
  git_diff: string | null;
  error: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  /** What the harness priced the run at. Null means it reported no price. */
  cost: number | null;
  /** Harness and model this run used; absent on records from older servers. */
  harness?: string | null;
  model?: string | null;
}

/** The Insights tile's one real number, plus the run counts it is made of. */
export interface TokenTotals {
  input: number;
  output: number;
  total: number;
}

/** What an upload returns: enough to show the file and name it later. */
/** What the phone sends to enable background alerts. No ticket content. */
export interface PushSubscriptionBody {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
}

export interface UploadedAttachment {
  path: string;
  mimeType: string;
  bytes: number;
}

export interface RepoStatus {
  /** The git repo the CLI is running in, for display. */
  name: string;
  indexing: boolean;
  index: {
    head: string | null;
    indexed_at: string;
    file_count: number;
    duration_ms: number;
  } | null;
}

/** A repo added to this board. Its cards run in its own checkout. */
export interface RepoEntry {
  name: string;
  root: string;
  added_at: string;
}

/** The home repo (the board's own folder) and the repos added to it. */
export interface RepoList {
  folderPicker?: boolean;
  home: { name: string; root: string };
  repos: RepoEntry[];
}

export type BoardEvent =
  | { type: "ticket_created"; ticket: Ticket }
  | { type: "ticket_updated"; ticket: Ticket }
  | { type: "ticket_deleted"; ticket: Ticket }
  | { type: "comment_added"; comment: Comment };

const TOKEN_KEY = "zelio.token";

/**
 * The token arrives in the URL once, then is stripped and kept in
 * sessionStorage. It never sits in the address bar or in a referrer.
 */
export function readToken(): string {
  const url = new URL(window.location.href);
  const fromQuery = url.searchParams.get("t");
  if (fromQuery) {
    window.sessionStorage.setItem(TOKEN_KEY, fromQuery);
    url.searchParams.delete("t");
    window.history.replaceState({}, "", url.toString());
    return fromQuery;
  }
  return window.sessionStorage.getItem(TOKEN_KEY) ?? "";
}

/** Accepts a bare token or the whole URL from the terminal. */
export function extractToken(input: string): string {
  const text = input.trim();
  if (!text) return "";
  try {
    return new URL(text).searchParams.get("t") ?? text;
  } catch {
    return text;
  }
}

export function saveToken(input: string): string {
  const token = extractToken(input);
  if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
  return token;
}

/** Carries the status code so the UI can tell "wrong token" from "server gone". */
export class BoardError extends Error {
  status: number;
  /** "mac_offline" is the one the banner needs; other codes stay diagnostic. */
  code: string | null;
  lastSeen: string | null;
  /** A timeout on a write: the board may or may not have applied it. */
  unknownOutcome: boolean;

  constructor(
    message: string,
    status: number,
    details: {
      code?: string | null;
      lastSeen?: string | null;
      unknownOutcome?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "BoardError";
    this.status = status;
    this.code = details.code ?? null;
    this.lastSeen = details.lastSeen ?? null;
    this.unknownOutcome = details.unknownOutcome ?? false;
  }
}

/** The whole board in one read. Comments stay on the per-ticket route. */
export interface Snapshot {
  rev: number;
  tickets: Ticket[];
  /**
   * Tickets taken off the board. Optional because a snapshot cached before this
   * field existed must still paint the first frame.
   */
  archived?: Ticket[];
  runs: Record<string, AgentRunRecord | null>;
  /** Every ticket's summed spend across its runs, keyed by ticket id. */
  costs: Record<string, number>;
  turnStatus: TurnStatus | null;
  runStatuses: RunStatus[];
  serverTime: string;
}

export interface BoardRev {
  rev: number;
  live?: number;
  online?: boolean;
  lastSeen?: string | null;
  build?: string | null;
}

/**
 * Mirrors the server's spec gate so a draft can name what it's missing instead
 * of just refusing to move. The server still decides — this only explains.
 *
 * The title is the one line here the ticket route rejects rather than parks, so
 * it is named as a gap too: the review surfaces would otherwise let a person
 * confirm a page with no heading and learn about it from a 400.
 */
export interface SpecCandidate {
  title: string;
  goal: string;
  out_of_scope: string;
  acceptance: string;
  likely_files: string[];
  context?: string[];
  plan?: string | null;
  /** Optional: verify is never a gap, so a card without it is still complete. */
  verify?: { label: string; command: string }[];
}

export function checkSpecGaps(ticket: SpecCandidate): string[] {
  const gaps: string[] = [];
  if (!ticket.title.trim()) gaps.push("a title");
  if (!ticket.goal.trim()) gaps.push("a goal");
  if (!ticket.out_of_scope.trim()) gaps.push("out of scope");
  if (!ticket.acceptance.trim()) gaps.push("acceptance criteria");
  if (ticket.likely_files.length === 0) gaps.push("likely files");
  return gaps;
}

/**
 * The trace a status event carries. A malformed row is dropped rather than
 * failing the whole list: one guess about a tool is not a reason to hide the
 * five calls the harness did report.
 */
export function readActions(value: unknown): AgentAction[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const actions: AgentAction[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const action = raw as Record<string, unknown>;
    if (
      typeof action.id !== "string" ||
      typeof action.label !== "string" ||
      typeof action.startedAt !== "number"
    ) {
      continue;
    }
    const state: ActionState =
      action.state === "running" ||
      action.state === "done" ||
      action.state === "failed" ||
      action.state === "timed_out" ||
      action.state === "cancelled"
        ? action.state
        : "done";
    actions.push({
      id: action.id,
      tool: typeof action.tool === "string" ? action.tool : null,
      name: typeof action.name === "string" ? action.name : "",
      detail: typeof action.detail === "string" ? action.detail : "",
      label: action.label,
      state,
      startedAt: action.startedAt,
      endedAt: typeof action.endedAt === "number" ? action.endedAt : undefined,
      output: typeof action.output === "string" ? action.output : undefined,
    });
  }
  return actions;
}

/**
 * The live turn status, off the event stream. `null` means the turn is over,
 * and an unreadable frame is treated the same way: a status line that hangs
 * around after the run has finished is worse than no line at all.
 */
export function readTurnStatus(message: MessageEvent<string>): TurnStatus | null {
  try {
    const body = JSON.parse(message.data) as { status?: Partial<TurnStatus> | null };
    const status = body.status;
    if (!status || typeof status.label !== "string") return null;
    return {
      label: status.label,
      tool: typeof status.tool === "string" ? status.tool : null,
      startedAt: typeof status.startedAt === "number" ? status.startedAt : undefined,
      actions: readActions(status.actions),
    };
  } catch {
    return null;
  }
}

/**
 * A ticket run's live activity, off the same event stream as the board. The
 * ticket state is still whatever the database says; this only describes the
 * process that happens to be running right now.
 */
/**
 * The workflow a run was started with, as the stream reports it. A malformed
 * frame reads as "no workflow": the card should show the board default rather
 * than half a list of checks.
 */
function readRunWorkflow(value: unknown): WorkflowRunSummary | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  if (body.stage !== "in_progress" || !Array.isArray(body.checks)) return undefined;

  const checks: WorkflowRunSummary["checks"] = [];
  for (const raw of body.checks) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const check = raw as Record<string, unknown>;
    if (typeof check.label !== "string" || typeof check.command !== "string") return undefined;
    checks.push({ label: check.label, command: check.command });
  }
  return {
    stage: "in_progress",
    checks,
  };
}

/**
 * A live usage total, accepted only when both token halves are finite numbers.
 * The cost is optional and null when the harness priced nothing.
 */
function readRunTokens(
  value: unknown,
): { input: number; output: number; cost: number | null } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  if (
    typeof body.input !== "number" ||
    !Number.isFinite(body.input) ||
    typeof body.output !== "number" ||
    !Number.isFinite(body.output)
  ) {
    return undefined;
  }
  const cost =
    typeof body.cost === "number" && Number.isFinite(body.cost) && body.cost >= 0
      ? body.cost
      : null;
  return { input: body.input, output: body.output, cost };
}

export function readRunStatus(message: MessageEvent<string>): RunStatus | null {
  try {
    const body = JSON.parse(message.data) as { run?: Partial<RunStatus> | null };
    const run = body.run;
    if (!run || typeof run.ticketId !== "string" || typeof run.label !== "string") return null;
    const phase =
      run.phase === "done" ||
      run.phase === "failed" ||
      run.phase === "cancelled" ||
      run.phase === "stalled"
        ? run.phase
        : "running";
    return {
      ticketId: run.ticketId,
      runId: typeof run.runId === "string" ? run.runId : "",
      label: run.label,
      tool: typeof run.tool === "string" ? run.tool : null,
      startedAt: typeof run.startedAt === "number" ? run.startedAt : Date.now(),
      endedAt: typeof run.endedAt === "number" ? run.endedAt : undefined,
      phase,
      profile: typeof run.profile === "string" ? run.profile : undefined,
      attempt: typeof run.attempt === "number" ? run.attempt : undefined,
      attempts: typeof run.attempts === "number" ? run.attempts : undefined,
      tail: Array.isArray(run.tail)
        ? run.tail.filter((line): line is string => typeof line === "string").slice(-3)
        : [],
      actions: readActions(run.actions),
      error: typeof run.error === "string" ? run.error : null,
      tokens: readRunTokens(run.tokens),
      workflow: readRunWorkflow(run.workflow),
    };
  } catch {
    return null;
  }
}

/** A typed comment arrives on the same stream as the ticket it belongs to. */
export function readComment(message: MessageEvent<string>): Comment | null {
  try {
    const event = JSON.parse(message.data) as { type?: string; comment?: Partial<Comment> };
    const comment = event.comment;
    if (
      event.type !== "comment_added" ||
      !comment ||
      typeof comment.id !== "string" ||
      typeof comment.ticket_id !== "string" ||
      typeof comment.text !== "string"
    ) {
      return null;
    }
    const type =
      comment.type === "comment" ||
      comment.type === "review" ||
      comment.type === "blocker" ||
      comment.type === "done" ||
      comment.type === "system"
        ? comment.type
        : "decision";
    return {
      id: comment.id,
      ticket_id: comment.ticket_id,
      type,
      text: comment.text,
      author: typeof comment.author === "string" ? comment.author : "agent",
      blocker_kind:
        comment.blocker_kind === "needs_human" || comment.blocker_kind === "decision"
          ? comment.blocker_kind
          : null,
      created_at:
        typeof comment.created_at === "string" ? comment.created_at : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/** A key for one write, so a transport retry is one write, not two. */
function idempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Every mutation goes through here. The key is set once per call; a timeout is
 * reported as an unknown outcome instead of being mistaken for a refusal.
 */
async function write(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 30_000,
): Promise<Response> {
  const next = new Headers(init.headers);
  if (!next.has("idempotency-key")) next.set("idempotency-key", idempotencyKey());
  const signal =
    typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  try {
    return await fetch(input, { ...init, headers: next, signal });
  } catch (cause) {
    if (
      cause instanceof DOMException &&
      (cause.name === "TimeoutError" || cause.name === "AbortError")
    ) {
      throw new BoardError(
        "The write timed out. The board may or may not have applied it; check before retrying.",
        0,
        { unknownOutcome: true },
      );
    }
    throw cause;
  }
}

/** The Zelio Cloud account the board is signed in as; see `/api/account`. */
export interface CloudAccount {
  id: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
}

export function createApi(token: string) {
  // A phone has no shell token: the Worker authenticates its HttpOnly session
  // cookie and the tunnel principal carries the rest. An empty header is not
  // sent, because the local server would read it as a bad token.
  const headers: Record<string, string> = token ? { "x-zelio-token": token } : {};

  return {
    /**
     * Who is signed in with Zelio Cloud on this Mac; null when signed out or on
     * a phone, which is never told. Any failure reads as "no account".
     */
    async account(): Promise<CloudAccount | null> {
      try {
        const response = await fetch("/api/account", { headers, cache: "no-store" });
        if (!response.ok) return null;
        const body = (await response.json().catch(() => null)) as {
          account?: CloudAccount;
        } | null;
        return body?.account ?? null;
      } catch {
        // Offline, or the board is restarting: the caller fires this and forgets it.
        return null;
      }
    },

    /** Who this tab is, and what it may render. A phone gets a tunnel principal. */
    async me(): Promise<{
      principal: { kind: "local" | "tunnel"; boardId?: string };
      capabilities: string[];
      build: string;
    }> {
      const response = await fetch("/api/me", { headers });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };
        throw new BoardError(
          body.error ?? `session unavailable (${response.status})`,
          response.status,
          { code: body.code ?? null },
        );
      }
      return (await response.json()) as {
        principal: { kind: "local" | "tunnel"; boardId?: string };
        capabilities: string[];
        build: string;
      };
    },

    /** Resolves only after the cloud confirms push-service acceptance. */
    async plannerQuestion(conversationId: string): Promise<void> {
      const response = await write("/api/orchestrator/planner-question", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ conversationId }),
      });
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.error ?? "Phone alert unavailable");
      }
    },

    /** The public VAPID key; 503 means this deployment has alerts turned off. */
    async pushKey(): Promise<string> {
      const response = await fetch("/api/push/key");
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };
        throw new BoardError(
          body.error ?? `alerts unavailable (${response.status})`,
          response.status,
          { code: body.code ?? null },
        );
      }
      return ((await response.json()) as { key: string }).key;
    },

    async subscribePush(subscription: PushSubscriptionBody): Promise<void> {
      const response = await write("/api/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(subscription),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };
        throw new BoardError(
          body.error ?? `alerts could not be enabled (${response.status})`,
          response.status,
          { code: body.code ?? null },
        );
      }
    },

    async unsubscribePush(): Promise<void> {
      const response = await write("/api/push", { method: "DELETE" });
      if (!response.ok) {
        throw new BoardError(`alerts could not be disabled (${response.status})`, response.status);
      }
    },

    /** One notification now, to every device that enabled alerts. */
    async testPush(): Promise<void> {
      const response = await write("/api/push/test", { method: "POST" });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };
        throw new BoardError(
          body.error ?? `could not send a test (${response.status})`,
          response.status,
          { code: body.code ?? null },
        );
      }
    },

    async tickets(): Promise<Ticket[]> {
      const response = await fetch("/api/tickets", { headers });
      if (!response.ok) {
        throw new BoardError(`board unavailable (${response.status})`, response.status);
      }
      const body = (await response.json()) as { tickets: Ticket[] };
      return body.tickets;
    },

    /**
     * The board snapshot with its revision ETag. A matching If-None-Match is a
     * 304 and no body, which is the whole point of the tick path.
     */
    async snapshot(etag?: string): Promise<{
      status: number;
      etag: string | null;
      snapshot: Snapshot | null;
    }> {
      const response = await fetch("/api/snapshot", {
        headers: {
          ...headers,
          ...(etag ? { "if-none-match": etag } : {}),
        },
      });
      if (response.status === 304) {
        return { status: 304, etag: response.headers.get("etag"), snapshot: null };
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
          lastSeen?: string | null;
        };
        throw new BoardError(
          body.error ?? `board unavailable (${response.status})`,
          response.status,
          { code: body.code ?? null, lastSeen: body.lastSeen ?? null },
        );
      }
      return {
        status: 200,
        etag: response.headers.get("etag"),
        snapshot: (await response.json()) as Snapshot,
      };
    },

    /** The Mac's build, compared with the DO hello to detect a stale Mac. */
    async version(): Promise<{
      version: string;
      protocol: number;
      build: string;
      /** The running CLI's npm package version; "unknown" when it could not be read. */
      cliVersion?: string;
    }> {
      const response = await fetch("/api/version", { headers });
      if (!response.ok) {
        throw new BoardError(`version unavailable (${response.status})`, response.status);
      }
      return (await response.json()) as {
        version: string;
        protocol: number;
        build: string;
        cliVersion?: string;
      };
    },

    /** The polling fallback: a revision, never ticket content. */
    async rev(): Promise<BoardRev> {
      const response = await fetch("/api/rev", { headers });
      if (!response.ok) {
        throw new BoardError(`revision unavailable (${response.status})`, response.status);
      }
      return (await response.json()) as BoardRev;
    },

    /** Local content-free ticks. A phone uses the WebSocket instead. */
    ticks(): EventSource {
      return new EventSource(`/api/ticks?t=${encodeURIComponent(token)}`);
    },

    /**
     * The bottom panel's shells. A local-only surface: the routes answer 403
     * over the tunnel, so the panel never renders on a phone.
     */
    async terminalSessions(): Promise<TerminalSession[]> {
      const response = await fetch("/api/terminal/sessions", { headers });
      if (!response.ok) {
        throw new BoardError(`terminal unavailable (${response.status})`, response.status);
      }
      return ((await response.json()) as { sessions: TerminalSession[] }).sessions;
    },

    async createTerminalSession(size: { cols: number; rows: number }): Promise<TerminalSession> {
      const response = await write("/api/terminal/sessions", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(size),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not start a shell (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { session: TerminalSession }).session;
    },

    /** Type into a session exactly as the keyboard would, escape codes included. */
    async terminalInput(id: string, data: string): Promise<void> {
      const response = await write(`/api/terminal/sessions/${encodeURIComponent(id)}/input`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ data }),
      });
      // A shell that ended mid-keystroke is a race, not an error worth a line.
      if (!response.ok && response.status !== 404 && response.status !== 409) {
        throw new BoardError(`the shell refused that (${response.status})`, response.status);
      }
    },

    async resizeTerminal(id: string, cols: number, rows: number): Promise<void> {
      const response = await write(`/api/terminal/sessions/${encodeURIComponent(id)}/resize`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ cols, rows }),
      });
      if (!response.ok && response.status !== 404 && response.status !== 409) {
        throw new BoardError(`could not resize the shell (${response.status})`, response.status);
      }
    },

    async deleteTerminalSession(id: string): Promise<void> {
      const response = await write(`/api/terminal/sessions/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!response.ok && response.status !== 404) {
        throw new BoardError(`could not end the shell (${response.status})`, response.status);
      }
    },

    /**
     * A session's screen as it happens. EventSource cannot set headers, so the
     * token rides the query string the way /api/ticks does.
     */
    terminalOutput(id: string): EventSource {
      return new EventSource(
        `/api/terminal/sessions/${encodeURIComponent(id)}/output?t=${encodeURIComponent(token)}`,
      );
    },

    /** The phone's hibernating tick socket; the cookie is the credential. */
    live(): WebSocket {
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      return new WebSocket(`${protocol}://${window.location.host}/api/live`);
    },

    /**
     * A phone link minted by this machine. The QR arrives as a PNG data URL so
     * the browser needs no QR package; the token stays in this response.
     */
    async pairPhone(): Promise<{ url: string; expiresAt: string; qr: string }> {
      const response = await write("/api/cloud/pair", { method: "POST", headers });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };
        throw new BoardError(
          body.error ?? `could not create a pairing link (${response.status})`,
          response.status,
          { code: body.code ?? null },
        );
      }
      return (await response.json()) as { url: string; expiresAt: string; qr: string };
    },

    /** Starts the Zelio Cloud sign-in that pairing a phone needs. */
    async cloudSignIn(): Promise<
      { status: "started" } | { status: "signed_in" } | { status: "plan_required"; message: string }
    > {
      const response = await write("/api/cloud/login", { method: "POST", headers });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not start sign-in (${response.status})`,
          response.status,
        );
      }
      return (await response.json()) as
        | { status: "started" }
        | { status: "signed_in" }
        | { status: "plan_required"; message: string };
    },

    /** One ticket with its timeline and its latest stored run. */
    async ticket(
      id: string,
    ): Promise<{ ticket: Ticket; comments: Comment[]; run: AgentRunRecord | null }> {
      const response = await fetch(`/api/tickets/${encodeURIComponent(id)}`, { headers });
      if (!response.ok)
        throw new BoardError(`could not load ticket (${response.status})`, response.status);
      return (await response.json()) as {
        ticket: Ticket;
        comments: Comment[];
        run: AgentRunRecord | null;
      };
    },

    /**
     * Every card's latest stored run, keyed by ticket id. The board reads this
     * once so a card can show its run's duration and cost unopened, and again
     * when a run finishes so the numbers are the finished ones.
     */
    async latestRuns(): Promise<{
      runs: Record<string, AgentRunRecord | null>;
      costs: Record<string, number>;
    }> {
      const response = await fetch("/api/runs/latest", { headers });
      if (!response.ok)
        throw new BoardError(`could not load the runs (${response.status})`, response.status);
      return (await response.json()) as {
        runs: Record<string, AgentRunRecord | null>;
        costs: Record<string, number>;
      };
    },

    /**
     * What the board has measured. Spend is the only tile Insights fills in
     * today; the token total stays in the payload for any other reader.
     */
    async metrics(): Promise<{ tokens: TokenTotals; cost: number | null }> {
      const response = await fetch("/api/metrics", { headers });
      if (!response.ok) {
        throw new BoardError(`could not load insights (${response.status})`, response.status);
      }
      return (await response.json()) as { tokens: TokenTotals; cost: number | null };
    },

    /** The latest run diff, split into files with counts for the changes card. */
    async ticketDiff(id: string): Promise<DiffSummary> {
      const response = await fetch(`/api/tickets/${encodeURIComponent(id)}/diff`, { headers });
      if (!response.ok)
        throw new BoardError(`could not load the diff (${response.status})`, response.status);
      return (await response.json()) as DiffSummary;
    },

    /** The agents a comment can mention, with what each run will use. */
    async profiles(): Promise<AgentProfile[]> {
      const response = await fetch("/api/profiles", { headers });
      if (!response.ok)
        throw new BoardError(`could not load profiles (${response.status})`, response.status);
      return ((await response.json()) as { profiles: AgentProfile[] }).profiles;
    },

    async setup(): Promise<SetupConfig> {
      const response = await fetch("/api/setup", { headers });
      if (!response.ok)
        throw new BoardError(`could not load setup (${response.status})`, response.status);
      return ((await response.json()) as { setup: SetupConfig }).setup;
    },

    async providers(): Promise<ProviderStatuses> {
      const response = await fetch("/api/providers", { headers });
      if (!response.ok)
        throw new BoardError(`could not check providers (${response.status})`, response.status);
      return ((await response.json()) as { providers: ProviderStatuses }).providers;
    },

    /** Starts the CLI's own login on the board machine. The status refresh shows the outcome. */
    async signIn(provider: SignInId): Promise<void> {
      const response = await write(`/api/providers/${provider}/sign-in`, {
        method: "POST",
        headers,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not start sign-in (${response.status})`,
          response.status,
        );
      }
    },

    /** Saves a key where the provider's own check reads it. The key is never sent back. */
    async saveProviderKey(provider: ProviderKeyId, key: string): Promise<void> {
      const response = await write(`/api/providers/${provider}/key`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ key }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not save the key (${response.status})`,
          response.status,
        );
      }
    },

    async installPi(): Promise<void> {
      const response = await write("/api/providers/pi/install", { method: "POST", headers });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not install Pi (${response.status})`,
          response.status,
        );
      }
    },

    /** Board-scoped settings: allocator ceiling and planner default thinking. */
    async settings(): Promise<BoardSettings> {
      const response = await fetch("/api/settings", { headers });
      if (!response.ok)
        throw new BoardError(`could not load settings (${response.status})`, response.status);
      return ((await response.json()) as { settings: BoardSettings }).settings;
    },

    async saveSettings(patch: Partial<BoardSettings>): Promise<BoardSettings> {
      const response = await write("/api/settings", {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not save settings (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { settings: BoardSettings }).settings;
    },

    /** The standing instructions saved per stage. A missing stage is the empty one. */
    async workflows(): Promise<Partial<Record<WorkflowStage, StageWorkflow>>> {
      const response = await fetch("/api/workflows", { headers });
      if (!response.ok)
        throw new BoardError(`could not load workflows (${response.status})`, response.status);
      return (
        (await response.json()) as { workflows: Partial<Record<WorkflowStage, StageWorkflow>> }
      ).workflows;
    },

    /**
     * Saves one stage's instructions. Blanking every field clears the row, so
     * the answer is what the server stored rather than what was sent.
     */
    async saveWorkflow(stage: WorkflowStage, workflow: StageWorkflow): Promise<StageWorkflow> {
      const response = await write(`/api/workflows/${encodeURIComponent(stage)}`, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ workflow }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not save the workflow (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { workflow: StageWorkflow }).workflow;
    },

    async updateProfile(name: string, patch: ProfilePatch): Promise<AgentProfile> {
      const response = await write(`/api/profiles/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not save ${name} (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { profile: AgentProfile }).profile;
    },

    /** Puts every profile back to the four seeded rows. */
    async resetProfiles(): Promise<AgentProfile[]> {
      const response = await write("/api/profiles/reset", { method: "POST", headers });
      if (!response.ok) {
        throw new BoardError(`could not reset profiles (${response.status})`, response.status);
      }
      return ((await response.json()) as { profiles: AgentProfile[] }).profiles;
    },

    /** Every skill, oldest first. */
    async skills(): Promise<Skill[]> {
      const response = await fetch("/api/skills", { headers });
      if (!response.ok)
        throw new BoardError(`could not load skills (${response.status})`, response.status);
      return ((await response.json()) as { skills: Skill[] }).skills;
    },

    async addSkill(skill: { name: string; text: string; source: string }): Promise<Skill> {
      const response = await write("/api/skills", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(skill),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not add the skill (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { skill: Skill }).skill;
    },

    /** Saves the text, or the enabled switch, of one skill. */
    async updateSkill(name: string, patch: { text?: string; enabled?: boolean }): Promise<Skill> {
      const response = await write(`/api/skills/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not save ${name} (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { skill: Skill }).skill;
    },

    /** Reads a GitHub file's text into a draft. The draft is saved only by addSkill. */
    async importSkill(url: string): Promise<SkillDraft> {
      const response = await write("/api/skills/import", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not load that file (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { skill: SkillDraft }).skill;
    },

    /**
     * Model ids a harness printed. A failure is data, not an exception: the page
     * still has to offer the free-text model field.
     */
    async agentModels(harness: string, includeHidden = false): Promise<AgentModelList> {
      const query = `${harness.trim() ? `?harness=${encodeURIComponent(harness.trim())}` : "?"}${includeHidden ? `${harness.trim() ? "&" : ""}includeHidden=true` : ""}`;
      const response = await fetch(`/api/agent-models${query}`, { headers });
      if (!response.ok) {
        return { harness, models: [], error: `model discovery failed (${response.status})` };
      }
      return (await response.json()) as AgentModelList;
    },

    /** A person's message. Mentions are resolved by the server and may start an agent. */
    async comment(id: string, text: string): Promise<Comment> {
      const response = await write(`/api/tickets/${encodeURIComponent(id)}/comments`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(body.error ?? `comment failed (${response.status})`, response.status);
      }
      return ((await response.json()) as { comment: Comment }).comment;
    },

    async createIssue(
      ticketId: string,
      commentId: string,
      issue: { title: string; body: string },
    ): Promise<{ url: string; comment: Comment | null }> {
      const response = await write(
        `/api/tickets/${encodeURIComponent(ticketId)}/comments/${encodeURIComponent(commentId)}/issue`,
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(issue),
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not create the issue (${response.status})`,
          response.status,
        );
      }
      return (await response.json()) as { url: string; comment: Comment | null };
    },

    /**
     * Deletes the ticket with its comments and runs. Its worktree and its
     * branch go with it, locally and on origin, so the answer is the card that
     * left.
     */
    async deleteTicket(id: string): Promise<Ticket> {
      const response = await write(`/api/tickets/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not delete the ticket (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { ticket: Ticket }).ticket;
    },

    /**
     * Stops the board's agent and hands the ticket to the person's own terminal
     * agent. The command carries a token shown only in this answer.
     */
    async handOff(id: string): Promise<HandoffResult> {
      const response = await write(`/api/tickets/${encodeURIComponent(id)}/handoff`, {
        method: "POST",
        headers,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not hand off the ticket (${response.status})`,
          response.status,
        );
      }
      return (await response.json()) as HandoffResult;
    },

    /** The ticket's checkout and a `cd` into it. A missing checkout is the server's refusal. */
    async ticketWorktree(id: string): Promise<TicketWorktree> {
      const response = await fetch(`/api/tickets/${encodeURIComponent(id)}/worktree`, { headers });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not read the worktree (${response.status})`,
          response.status,
        );
      }
      return (await response.json()) as TicketWorktree;
    },

    /**
     * One board move. The board only offers moves the state machine allows, and
     * the server refuses the rest: a card that moves on screen has already
     * moved in the database.
     */
    async transition(id: string, to: State): Promise<Ticket> {
      const response = await write(`/api/tickets/${encodeURIComponent(id)}/transition`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ to }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not move the ticket (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { ticket: Ticket }).ticket;
    },

    async mergeOptions(id: string): Promise<MergeOptions> {
      const response = await fetch(`/api/tickets/${encodeURIComponent(id)}/merge`, { headers });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not read merge status (${response.status})`,
          response.status,
        );
      }
      return (await response.json()) as MergeOptions;
    },

    async mergeTicket(id: string, method: MergeMethod, headSha: string): Promise<void> {
      const response = await write(`/api/tickets/${encodeURIComponent(id)}/merge`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ method, headSha }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not merge pull request (${response.status})`,
          response.status,
        );
      }
    },

    /** GitHub's checks on the ticket's pull request. A list that could not be read is an error. */
    async pullRequestChecks(id: string): Promise<PullRequestCheck[]> {
      const response = await fetch(`/api/tickets/${encodeURIComponent(id)}/checks`, { headers });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not read GitHub checks (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { checks: PullRequestCheck[] }).checks;
    },

    /** Starts one run on the ticket's branch to fix one failing check. */
    async fixCheck(id: string, name: string): Promise<void> {
      const response = await write(`/api/tickets/${encodeURIComponent(id)}/checks/fix`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not start the fix (${response.status})`,
          response.status,
        );
      }
    },

    /**
     * Empties Complete. The rows, their comments and their runs stay; the next
     * snapshot simply stops carrying them. Emptying an empty column is a no-op.
     */
    async archiveDone(): Promise<number> {
      const response = await write("/api/tickets/archive-done", { method: "POST", headers });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not archive completed tickets (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { archived: number }).archived;
    },

    /**
     * Whether dictation can run. "Not installed" and "model not downloaded"
     * read the same in a transcript but need different answers, so the board
     * asks before it offers a microphone.
     */
    async voice(): Promise<VoiceStatus> {
      const response = await fetch("/api/voice", { headers });
      if (!response.ok) {
        throw new BoardError(`voice status failed (${response.status})`, response.status);
      }
      return (await response.json()) as VoiceStatus;
    },

    /** The one-time model fetch. Idempotent: a second call returns the status. */
    async prepareVoice(): Promise<VoiceStatus> {
      const response = await write("/api/voice/prepare", { method: "POST", headers });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `voice setup failed (${response.status})`,
          response.status,
        );
      }
      return (await response.json()) as VoiceStatus;
    },

    /** A recorded WAV in, whatever whisper heard out. Empty is a real answer. */
    async transcribe(wav: ArrayBuffer): Promise<string> {
      const response = await write("/api/voice/transcribe", {
        method: "POST",
        headers: { ...headers, "content-type": "audio/wav" },
        body: wav,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not transcribe that (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { text: string }).text;
    },

    /** Whether the repo map is ready, and what it covers. */
    async repo(): Promise<RepoStatus> {
      const response = await fetch("/api/repo", { headers });
      if (!response.ok)
        throw new BoardError(`repo status failed (${response.status})`, response.status);
      return (await response.json()) as RepoStatus;
    },

    /** The home repo and the repos added to this board. */
    async repos(): Promise<RepoList> {
      const response = await fetch("/api/repos", { headers });
      if (!response.ok)
        throw new BoardError(`repos unavailable (${response.status})`, response.status);
      return (await response.json()) as RepoList;
    },

    /** Adds a repo folder by absolute path. The server's refusal is the message. */
    async pickRepoFolder(): Promise<string | null> {
      const response = await write("/api/repos/pick-folder", { method: "POST", headers });
      const body = (await response.json()) as { path: string | null; error?: string };
      if (!response.ok)
        throw new BoardError(body.error ?? "Could not open the folder picker.", response.status);
      return body.path;
    },

    /** Adds a repo folder by absolute path. The server's refusal is the message. */
    async addRepo(path: string): Promise<RepoEntry> {
      const response = await write("/api/repos", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ path }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not add that repo (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { repo: RepoEntry }).repo;
    },

    /** Detaches an added repo; its cards are archived. The server's refusal is the message. */
    async removeRepo(name: string): Promise<{ removed: string; archived: number }> {
      const response = await write(`/api/repos/${encodeURIComponent(name)}`, {
        method: "DELETE",
        headers,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not remove that repo (${response.status})`,
          response.status,
        );
      }
      return (await response.json()) as { removed: string; archived: number };
    },

    /** The transcript and the plan under review, as the server has them. */
    async conversation(conversationId?: string): Promise<Conversation> {
      const path = conversationId
        ? `/api/orchestrator?conversationId=${encodeURIComponent(conversationId)}`
        : "/api/orchestrator";
      const response = await fetch(path, { headers });
      if (!response.ok) {
        throw new BoardError(
          `could not load the conversation (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { conversation: Conversation }).conversation;
    },

    /** Chat mode's thread list: panel conversations with their sidebar facts. */
    async threads(): Promise<ThreadSummary[]> {
      const response = await fetch("/api/orchestrator/threads", { headers });
      if (!response.ok) {
        throw new BoardError(`could not list threads (${response.status})`, response.status);
      }
      return ((await response.json()) as { conversations: ThreadSummary[] }).conversations;
    },

    async newThread(
      environment?: "local" | "worktree",
      repo?: string | null,
    ): Promise<Conversation> {
      const response = await write("/api/orchestrator/threads", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          ...(environment ? { environment } : {}),
          ...(repo !== undefined ? { repo } : {}),
        }),
      });
      if (!response.ok) {
        throw new BoardError(`could not start a new thread (${response.status})`, response.status);
      }
      return ((await response.json()) as { conversation: Conversation }).conversation;
    },

    async forkThread(conversationId: string): Promise<Conversation> {
      const response = await write("/api/orchestrator/threads/fork", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ conversationId }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not fork the thread (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { conversation: Conversation }).conversation;
    },

    async threadMeta(
      conversationId: string,
      patch: {
        title?: string;
        pinned?: boolean;
        archived?: boolean;
        environment?: "local" | "worktree";
        repo?: string | null;
      },
    ): Promise<ThreadSummary> {
      const response = await write("/api/orchestrator/threads/meta", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ conversationId, ...patch }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not update the thread (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { conversation: ThreadSummary }).conversation;
    },

    /**
     * A screenshot on its way into a task. The file itself goes up as a raw
     * body; the server sniffs the bytes and answers with the path to send back
     * with the turn and, eventually, with the ticket.
     */
    async uploadImage(file: File): Promise<UploadedAttachment> {
      const type = file.type || "image/png";
      const response = await write("/api/attachments", {
        method: "POST",
        headers: { ...headers, "content-type": type },
        body: file,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not attach that image (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { attachment: UploadedAttachment }).attachment;
    },

    /** Drops screenshots from a plan the person discarded. Best effort. */
    async deleteImages(paths: string[]): Promise<void> {
      if (paths.length === 0) return;
      await write("/api/attachments", {
        method: "DELETE",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ paths }),
      });
    },

    /**
     * A description in, the whole conversation back. Capture is a door into the
     * planner, so the card it returns still has to pass the spec gate before
     * anything runs.
     */
    async newTask(
      text: string,
      attachments: string[] = [],
      thinking?: ThinkingLevel,
      model?: string,
      harness?: string,
    ): Promise<Conversation> {
      const response = await write(
        "/api/orchestrator/intent",
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            text: text.trim(),
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(thinking ? { thinking } : {}),
            ...(model ? { model } : {}),
            ...(harness ? { harness } : {}),
          }),
        },
        PLAN_TURN_CLIENT_WAIT_MS,
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(body.error ?? `capture failed (${response.status})`, response.status);
      }
      return ((await response.json()) as { conversation: Conversation }).conversation;
    },

    /**
     * One message in; the whole conversation back. Slow: it reads the repo first.
     * Answers ride along in the same message, because several questions are one
     * turn, not one turn each.
     */
    async send(
      text: string,
      answers?: PlanAnswer[],
      conversationId?: string,
      attachments: string[] = [],
      thinking?: ThinkingLevel,
      model?: string,
      harness?: string,
    ): Promise<Conversation> {
      const response = await write(
        "/api/orchestrator/messages",
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            text,
            ...(answers && answers.length > 0 ? { answers } : {}),
            // Omitted by the panel, which means "the chat on screen". A wizard
            // sends its own session id so the turn lands there instead.
            ...(conversationId ? { conversationId } : {}),
            // Sent again on every wizard turn: the planner is a fresh process each
            // time, and the screenshots are still the reference.
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(thinking ? { thinking } : {}),
            ...(model ? { model } : {}),
            ...(harness ? { harness } : {}),
          }),
        },
        PLAN_TURN_CLIENT_WAIT_MS,
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(body.error ?? `plan failed (${response.status})`, response.status);
      }
      return ((await response.json()) as { conversation: Conversation }).conversation;
    },

    /** An edit made in the review sheet, so the next turn sees the person's wording. */
    /**
     * Chat mode's streaming turn: reply deltas arrive as SSE `delta` events
     * (each a raw text chunk), then one `done` carries the stored conversation
     * — the same record the non-streaming route returns.
     */
    async streamChat(
      text: string,
      options: {
        conversationId?: string;
        thinking?: ThinkingLevel;
        model?: string;
        harness?: string;
        onDelta: (delta: string) => void;
      },
    ): Promise<Conversation> {
      // Not write(): chat is its own surface, not a board mutation — no
      // idempotency key, no 30s board-write timeout, no board wording on
      // failure. A coding turn may legitimately run for minutes.
      const response = await fetch("/api/orchestrator/chat/stream", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          text,
          ...(options.conversationId ? { conversationId: options.conversationId } : {}),
          ...(options.thinking ? { thinking: options.thinking } : {}),
          ...(options.model ? { model: options.model } : {}),
          ...(options.harness ? { harness: options.harness } : {}),
        }),
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not start the chat turn (${response.status})`,
          response.status,
        );
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? "";
        for (const chunk of chunks) {
          const line = chunk.split("\n").find((entry) => entry.startsWith("data:"));
          if (!line) continue;
          const event = JSON.parse(line.slice("data:".length).trim()) as
            | { type: "delta"; text: string }
            | { type: "done"; conversation: Conversation }
            | { type: "error"; error: string };
          if (event.type === "delta") options.onDelta(event.text);
          else if (event.type === "done") return event.conversation;
          else if (event.type === "error") throw new BoardError(event.error, response.status);
        }
      }
      throw new BoardError("the chat stream ended without a reply", response.status);
    },

    async savePlan(cards: DraftCard[], conversationId?: string): Promise<Conversation> {
      const response = await write("/api/orchestrator/plan", {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ cards, ...(conversationId ? { conversationId } : {}) }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not save the draft (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { conversation: Conversation }).conversation;
    },

    async newChat(): Promise<Conversation> {
      const response = await write("/api/orchestrator/reset", { method: "POST", headers });
      if (!response.ok) {
        throw new BoardError(`could not start a new chat (${response.status})`, response.status);
      }
      return ((await response.json()) as { conversation: Conversation }).conversation;
    },

    /** Closes the review: the cards exist now, so the plan is no longer a draft. */
    async planConfirmed(
      counts: { created: number; kept: number },
      conversationId?: string,
    ): Promise<Conversation> {
      const response = await write("/api/orchestrator/confirmed", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ ...counts, ...(conversationId ? { conversationId } : {}) }),
      });
      if (!response.ok) {
        throw new BoardError(`could not close the plan (${response.status})`, response.status);
      }
      return ((await response.json()) as { conversation: Conversation }).conversation;
    },

    async createTicket(
      card: SpecCandidate & { title: string; depends_on?: string[] },
      attachments: string[] = [],
      options: { quick?: boolean; conversationId?: string; plannerHarness?: string } = {},
    ): Promise<Ticket> {
      const response = await write("/api/tickets", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          ...card,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(options.quick ? { quick: true } : {}),
          ...(options.conversationId ? { conversationId: options.conversationId } : {}),
          ...(options.quick && options.plannerHarness
            ? { plannerHarness: options.plannerHarness }
            : {}),
        }),
      });
      if (!response.ok)
        throw new BoardError(`could not create ticket (${response.status})`, response.status);
      return ((await response.json()) as { ticket: Ticket }).ticket;
    },

    async confirmTicket(id: string, options: { quick?: boolean } = {}): Promise<Ticket> {
      const response = await write(`/api/tickets/${id}/confirm`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(options.quick ? { quick: true } : {}),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new BoardError(
          body.error ?? `could not confirm ticket (${response.status})`,
          response.status,
        );
      }
      return ((await response.json()) as { ticket: Ticket }).ticket;
    },
  };
}
