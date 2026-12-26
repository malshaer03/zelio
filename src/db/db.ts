import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import type {
  ChatMessage,
  Conversation,
  ConversationKind,
  DraftCard,
} from "../orchestrator/types.js";
import { attachmentPaths } from "../attachments.js";
import type { AreaNote } from "../orchestrator/area-notes.js";
import type { RepoIndex } from "../repo/index.js";
import { MAX_ACTION_OUTPUT } from "../run/actions.js";
import type { RunToolCall } from "../run/types.js";
import { PROFILES, type AgentProfile, type ProfilePatch } from "../run/profiles.js";
import { normaliseRunResult, type RunResult, type CommandEvidence } from "../run/result.js";
import {
  asMaxAgents,
  asPlannerThinking,
  DEFAULT_MAX_AGENTS,
  DEFAULT_PLANNER_CHOICE_ENABLED,
  DEFAULT_TESTS_FIRST_ENABLED,
  DEFAULT_PLANNER_THINKING,
  type BoardSettings,
} from "../run/settings.js";
import { skillIds } from "../run/skills.js";
import { parseThinkingLevel, type ThinkingLevel } from "../run/thinking.js";
import {
  emptyWorkflow,
  hasWorkflow,
  isWorkflowStage,
  normaliseWorkflow,
  type StageWorkflow,
  type WorkflowStage,
} from "../run/workflow.js";
import {
  canTransition,
  checkSpec,
  describeRefusal,
  TransitionError,
  type SpecFields,
  type State,
} from "./lifecycle.js";

/** A command the board runs after a developer turn to decide the ticket is done. */
export interface VerifyCheck {
  label: string;
  command: string;
}

const MAX_VERIFY_CHECKS = 6;

/**
 * Keeps only well-formed checks: a label of 1-80 characters and a command of
 * 1-300 characters, both trimmed. Anything else is dropped silently, and the
 * list is capped at six. A non-array reads as no checks.
 */
export function normaliseVerify(value: unknown): VerifyCheck[] {
  if (!Array.isArray(value)) return [];
  const checks: VerifyCheck[] = [];
  for (const entry of value) {
    if (checks.length >= MAX_VERIFY_CHECKS) break;
    if (!entry || typeof entry !== "object") continue;
    const { label, command } = entry as { label?: unknown; command?: unknown };
    if (typeof label !== "string" || typeof command !== "string") continue;
    const trimmedLabel = label.trim();
    const trimmedCommand = command.trim();
    if (trimmedLabel.length < 1 || trimmedLabel.length > 80) continue;
    if (trimmedCommand.length < 1 || trimmedCommand.length > 300) continue;
    checks.push({ label: trimmedLabel, command: trimmedCommand });
  }
  return checks;
}

/** A malformed or hostile column reads as "no checks", never as a crash. */
function parseVerify(value: unknown): VerifyCheck[] {
  if (typeof value !== "string") return [];
  try {
    return normaliseVerify(JSON.parse(value));
  } catch {
    return [];
  }
}

export interface Ticket extends SpecFields {
  id: string;
  title: string;
  /** Facts the planner read that the developer must not have to rediscover. */
  context?: string[];
  /** Detailed planner handoff, stored with the ticket and outside project files. */
  plan?: string | null;
  /**
   * Screenshots the person attached while describing the task, relative to the
   * repo root. They are references for the run, not board records: the files
   * live in `.zelio/attachments/` and a deleted ticket leaves them orphaned.
   */
  attachments: string[];
  /** Commands the board runs after the developer's turn; they decide whether the ticket is done. */
  verify: VerifyCheck[];
  state: State;
  profile: string | null;
  /**
   * The thinking effort the planner chose for this ticket's developer run, or
   * null to use the profile's own level. It is a property of the work, not of
   * the person: a card that is hard to prove deserves the effort, and a rename
   * does not.
   */
  thinking?: ThinkingLevel | null;
  /**
   * The model this ticket's developer run uses, as the developer harness names
   * it, or null for the profile's own. Chosen on the card, like `thinking`.
   */
  model?: string | null;
  /** Harness whose model catalog the planner used for this card. */
  planner_harness?: string | null;
  /** Explicit developer harness selected by the person. */
  developer_harness?: string | null;
  /**
   * The ids of the skills the planner chose for this ticket's developer run.
   * Read against the skill store when a run starts, so one disabled or deleted
   * since is left out.
   */
  skills?: string[];
  blocker_kind: "decision" | "needs_human" | null;
  blocker_reason: string | null;
  blocker_unblock: string | null;
  /**
   * The one place a blocker is fixed, when the board knows it: "edit_agents"
   * means the run's model is not on its harness, so the person picks one in
   * Edit agents. Set only while blocked.
   */
  blocker_action?: "edit_agents" | null;
  /**
   * Quick tickets may enter Todo with a gapped spec: a prepare pass fills the
   * missing fields before the allocator is allowed to queue them.
   */
  quick?: boolean;
  /** Why the last prepare pass left this ticket parked in Todo, or null. */
  prepare_error?: string | null;
  /**
   * The pull request this ticket opened, when the board has seen one. A run
   * that opened it on the ticket branch fills this in; an agent's done comment
   * that reports a URL fills it too, because a PR opened elsewhere is still a
   * fact about this ticket.
   */
  pr_url?: string | null;
  /** The conversation this ticket was confirmed from, when it was. */
  conversation_id?: string | null;
  /**
   * The branch its checkout was created on, written once. A checkout made before
   * title branches is recorded as the name it already carries, and a restart
   * never renames it.
   */
  branch?: string | null;
  /**
   * When the card was taken off the board, or null while it is still shown.
   * Archiving keeps the row, its comments and its runs: only listTickets()
   * stops returning it.
   */
  archived_at?: string | null;
  /**
   * The name of the added repository this card works in, or null for the home
   * repo. Its worktree, branch, AGENTS.md and merge watching all live there.
   */
  repo?: string | null;
  /**
   * The tickets whose pull requests must be merged before the board queues this
   * one. It only holds a card in Todo: once the card has left, by release or by
   * hand, the list is a record.
   */
  depends_on?: string[];
  /** When the merge watcher saw this ticket's pull request merged, or null. */
  merged_at?: string | null;
  /**
   * Who has the ticket while it is `handed_off`: the harness the person took it
   * into and the session they resumed. The token that lets that agent write to
   * the card is stored hashed and never leaves the database.
   */
  handoff?: TicketHandoff | null;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
}

export interface TicketHandoff {
  harness: string;
  session: string | null;
  at: string;
}

/** A local git repository attached to this board besides the home repo. */
export interface ProjectRepo {
  name: string;
  root: string;
  added_at: string;
}

/**
 * What a comment offers the person beyond its text. A manager comment can carry
 * a ready-to-paste prompt for the user's own coding assistant, or an issue
 * draft; `issue.url` is filled once it is filed.
 */
export interface CommentActions {
  fixPrompt?: string;
  issue?: { title: string; body: string; url?: string };
}

/** Tolerant read of the stored JSON: anything malformed is no actions at all. */
function parseCommentActions(raw: unknown): CommentActions | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const value = parsed as Record<string, unknown>;
  const actions: CommentActions = {};
  if (typeof value.fixPrompt === "string") actions.fixPrompt = value.fixPrompt;
  const issue = value.issue as Record<string, unknown> | null | undefined;
  if (issue && typeof issue === "object") {
    if (typeof issue.title === "string" && typeof issue.body === "string") {
      actions.issue = {
        title: issue.title,
        body: issue.body,
        ...(typeof issue.url === "string" ? { url: issue.url } : {}),
      };
    }
  }
  return actions;
}

export interface Comment {
  id: string;
  ticket_id: string;
  /** A human message, or a typed event the board acts on. */
  type: "comment" | "review" | "decision" | "blocker" | "done" | "system";
  text: string;
  author: string;
  /** Only blockers carry a kind; the rest are null. */
  blocker_kind: "decision" | "needs_human" | null;
  created_at: string;
  reply_to?: string | null;
  run_id?: string | null;
  /** Absent on comments with no offered actions, and on rows whose JSON did not parse. */
  actions?: CommentActions;
}

export interface AgentRunRecord {
  id: string;
  ticket_id: string;
  /**
   * Which attempt at this ticket the row describes. One ticket can be run more
   * than once after a stall, and the count has to survive a restart: it is what
   * the escalation and the card's "attempt 2 of 2" are read from.
   */
  attempt: number;
  /**
   * How the process ended, not how the ticket stands. `stalled` is a run that
   * ended while its ticket still said `in_progress`: it never reported a status,
   * so the card is nobody's job any more.
   */
  state: "running" | "completed" | "failed" | "cancelled" | "stalled";
  started_at: string;
  ended_at: string | null;
  exit_code: number | null;
  git_status: string | null;
  git_diff: string | null;
  error: string | null;
  /**
   * What the harness reported for the whole run. Null when it reported no
   * usage at all: a missing number is not the same as zero, and the board must
   * not invent one from the prompt or the transcript.
   */
  input_tokens: number | null;
  output_tokens: number | null;
  /**
   * What the harness said the run cost, in dollars. Null when it reported no
   * price at all, which is not the same as a free run.
   */
  cost: number | null;
  /**
   * The stage workflow this run started with, if one was configured. Snapshot,
   * not a join: editing the workflow later must not rewrite what an earlier run
   * was told.
   */
  workflow_stage: WorkflowStage | null;
  workflow: StageWorkflow | null;
  /**
   * The harness session this run opened. A fresh run seeds it with its own id,
   * and a resumed run keeps the id it was given: the conversation is what has
   * to survive a restart, not only the diff.
   */
  session_id: string | null;
  /**
   * How many times this attempt has been resumed after a restart. It lives on
   * the row because the counter has to outlive the process it describes: a run
   * that keeps dying must not resume forever.
   */
  resume_count: number;
  /** The profile and harness the run started with, so a resume stays compatible. */
  profile: string | null;
  harness: string | null;
  /**
   * The model the run was started with, as resolved for its harness. Null when
   * the run resolved to none, and for runs recorded before the column existed.
   */
  model: string | null;
  job_source: "ticket" | "comment" | "conflict" | "check";
  job_prompt: string | null;
  job_system_prompt: string | null;
  result_report?: RunResult | null;
  command_evidence?: CommandEvidence[];
}

export type BoardEvent =
  | { type: "ticket_created"; ticket: Ticket }
  | { type: "ticket_updated"; ticket: Ticket }
  /** The card is gone for good. The client drops it rather than patching it. */
  | { type: "ticket_deleted"; ticket: Ticket }
  | { type: "comment_added"; comment: Comment }
  /** An added repository was attached or removed; the board's revision moves with it. */
  | { type: "repo_changed"; name: string };

const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE IF NOT EXISTS tickets (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    goal          TEXT NOT NULL DEFAULT '',
    out_of_scope  TEXT NOT NULL DEFAULT '',
    acceptance    TEXT NOT NULL DEFAULT '',
    likely_files  TEXT NOT NULL DEFAULT '[]',
    context       TEXT NOT NULL DEFAULT '[]',
    plan          TEXT,
    attachments   TEXT NOT NULL DEFAULT '[]',
    state         TEXT NOT NULL,
    profile       TEXT,
    blocker_kind  TEXT,
    blocker_reason TEXT,
    blocker_unblock TEXT,
    quick         INTEGER NOT NULL DEFAULT 0,
    prepare_error TEXT,
    pr_url        TEXT,
    branch        TEXT,
    archived_at   TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    confirmed_at  TEXT
  );

  CREATE TABLE IF NOT EXISTS comments (
    id         TEXT PRIMARY KEY,
    ticket_id    TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    type         TEXT NOT NULL,
    text         TEXT NOT NULL,
    author       TEXT NOT NULL,
    blocker_kind TEXT,
    created_at   TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_tickets_state ON tickets(state);
  CREATE INDEX IF NOT EXISTS idx_comments_ticket ON comments(ticket_id, created_at);
  `,
  `
  -- The orchestrator conversation outlives the tab: a reload, a laptop lid, or
  -- a plan you did not confirm should not be lost. One conversation is active
  -- at a time; "new chat" starts another row rather than deleting the old one.
  --
  -- "kind" keeps two surfaces apart. A "task" conversation belongs to one
  -- new-task wizard session: the person drafting a ticket is not chatting with
  -- the orchestrator, so those turns must never appear in the panel, and the
  -- panel's chat must never be what a wizard's turn writes into.
  CREATE TABLE IF NOT EXISTS conversations (
    id           TEXT PRIMARY KEY,
    plan         TEXT,
    planner_harness TEXT,
    planner_model TEXT,
    summary      TEXT,
    summary_from TEXT,
    kind         TEXT NOT NULL DEFAULT 'panel',
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS orchestrator_messages (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role            TEXT NOT NULL,
    content         TEXT NOT NULL,
    kind            TEXT NOT NULL DEFAULT 'message',
    created_at      TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_orchestrator_messages
    ON orchestrator_messages(conversation_id, created_at);
  `,
  `
  -- What each ticket run actually did. The board state stays on the ticket; this
  -- is the evidence beside it: exit code, working-tree status and the diff the
  -- agent left for review.
  CREATE TABLE IF NOT EXISTS agent_runs (
    id          TEXT PRIMARY KEY,
    ticket_id   TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    state       TEXT NOT NULL,
    started_at  TEXT NOT NULL,
    ended_at    TEXT,
    exit_code   INTEGER,
    git_status  TEXT,
    git_diff    TEXT,
    error       TEXT,
    input_tokens  INTEGER,
    output_tokens INTEGER,
    cost          REAL
  );

  CREATE INDEX IF NOT EXISTS idx_agent_runs_ticket
    ON agent_runs(ticket_id, started_at);
  `,
  `
  -- A cache, not a record: one row, rewritten whenever the repo moves. Keeping
  -- it in the database means the second message of a session does not pay for
  -- the repo tour the first one already did.
  CREATE TABLE IF NOT EXISTS repo_index (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    head_sha   TEXT,
    indexed_at TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    json       TEXT NOT NULL
  );
  `,
  `
  -- A cache, not a record: one short note per source folder, written in the
  -- background by a read-only scout and rewritten when the folder's files
  -- change. It survives a board reset because it describes the repo, not the board.
  CREATE TABLE IF NOT EXISTS area_notes (
    path       TEXT PRIMARY KEY,
    hash       TEXT NOT NULL,
    head       TEXT,
    note       TEXT NOT NULL,
    written_at TEXT NOT NULL
  );
  `,
  `
  -- What each planner turn cost. A log, not a record: nothing on the board reads
  -- it, so it is written once and never updated. Tokens are absent on purpose —
  -- the harness does not report them, and a guessed number is worse than none.
  CREATE TABLE IF NOT EXISTS planner_turns (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    kind            TEXT NOT NULL,
    mode            TEXT,
    ok              INTEGER NOT NULL,
    error           TEXT,
    duration_ms     INTEGER NOT NULL,
    index_ms        INTEGER NOT NULL DEFAULT 0,
    first_event_ms  INTEGER,
    harness_ms      INTEGER NOT NULL DEFAULT 0,
    tool_calls      INTEGER NOT NULL DEFAULT 0,
    tool_errors     INTEGER NOT NULL DEFAULT 0,
    tool_budget     INTEGER NOT NULL DEFAULT 0,
    capped          TEXT,
    prompt_chars    INTEGER NOT NULL DEFAULT 0,
    output_chars    INTEGER NOT NULL DEFAULT 0,
    questions       INTEGER NOT NULL DEFAULT 0,
    cards           INTEGER NOT NULL DEFAULT 0,
    started_at      TEXT NOT NULL,
    -- What the model wrote, kept only when the turn failed on that text.
    output          TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_planner_turns_started
    ON planner_turns(started_at);
  `,
  `
  -- Agent profiles are configuration, not board record: they survive a board
  -- reset and are only rewritten by the profile routes. The seed rows are
  -- inserted below so a fresh board opens with the four known agents.
  CREATE TABLE IF NOT EXISTS agent_profiles (
    name         TEXT PRIMARY KEY,
    model        TEXT NOT NULL DEFAULT '',
    harness      TEXT NOT NULL DEFAULT '',
    thinking     TEXT NOT NULL,
    touches_repo INTEGER NOT NULL DEFAULT 0,
    extra_prompt TEXT NOT NULL DEFAULT '',
    position     INTEGER NOT NULL DEFAULT 0
  );
  `,
  `
  -- Standing instructions a person saved against a stage. Config, not a record:
  -- it is read every time a run starts, and it survives a board clear. An empty
  -- stage has no row rather than an empty string, so "using the board defaults"
  -- and "saved as empty" cannot disagree.
  CREATE TABLE IF NOT EXISTS stage_workflows (
    stage               TEXT PRIMARY KEY,
    checks              TEXT NOT NULL DEFAULT '[]',
    allow_ticket_checks INTEGER NOT NULL DEFAULT 1,
    notes               TEXT NOT NULL DEFAULT '',
    ask_first           TEXT NOT NULL DEFAULT '[]',
    updated_at          TEXT NOT NULL
  );
  `,
  `
  -- Manager notes used to queue here for the Workflows page, one near-identical
  -- rewrite per run. They are a comment on the ticket now; the queue is gone.
  DROP TABLE IF EXISTS workflow_suggestions;
  `,
  `
  -- The board's revision is a counter, not a timestamp: a client that saw
  -- revision 41 asks for 41 and gets a 304, without the server trusting a clock.
  -- It survives a restart because the board it describes does.
  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- A retried write is answered with the first attempt's response. The window
  -- is bounded by created_at; a key outside it is simply forgotten, because an
  -- idempotency key is not a durable record of the request.
  CREATE TABLE IF NOT EXISTS idempotency_keys (
    key        TEXT PRIMARY KEY,
    method     TEXT NOT NULL,
    path       TEXT NOT NULL,
    status     INTEGER NOT NULL,
    headers    TEXT NOT NULL DEFAULT '{}',
    body       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_idempotency_created
    ON idempotency_keys(created_at);
  `,
  `
  -- Every completed tool call of a run, not the 12-row board trace. A manager
  -- pass reads this to see repeats the trace has already dropped. Keyed by the
  -- run and a sequence number, so a run's rows come back in the order they ran.
  CREATE TABLE IF NOT EXISTS run_tool_calls (
    run_id     TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    tool       TEXT NOT NULL,
    detail     TEXT NOT NULL DEFAULT '',
    path       TEXT,
    state      TEXT NOT NULL,
    blocked    INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    ended_at   INTEGER NOT NULL,
    output     TEXT,
    PRIMARY KEY (run_id, seq)
  );
  `,
  `
  -- Repositories attached to this board besides the home repo. A card with a
  -- non-null tickets.repo works in that repository's checkout.
  CREATE TABLE IF NOT EXISTS project_repos (
    name     TEXT PRIMARY KEY,
    root     TEXT NOT NULL UNIQUE,
    added_at TEXT NOT NULL
  );
  `,
  `
  -- How long each Verify or workflow-check command took the last time the board
  -- ran it, keyed by the exact command string. The developer prompt quotes it,
  -- so an agent knows a slow command is slow before its shell returns early.
  -- repo is '' for the home repo and the project_repos name otherwise.
  CREATE TABLE IF NOT EXISTS command_durations (
    repo        TEXT NOT NULL DEFAULT '',
    command     TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    measured_at TEXT NOT NULL,
    PRIMARY KEY (repo, command)
  );
  `,
  `
  -- Reusable agent guidance a person keeps on the board. Config, not record: it
  -- survives a board reset. The name is the key, so a skill is found by what it
  -- is called. source is the GitHub link it was loaded from, or '' when typed.
  CREATE TABLE IF NOT EXISTS skills (
    name       TEXT PRIMARY KEY,
    body       TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT '',
    enabled    INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  `,
];

/** A run keeps at most this many tool-call rows; later calls are not recorded. */
export const MAX_RUN_TOOL_CALLS = 500;

/**
 * A failed turn keeps at most this much of what the model wrote. The tail is
 * kept, because the plan block is the last thing it writes.
 */
export const MAX_PLANNER_OUTPUT_CHARS = 100_000;

/** One planner turn, as it is stored. */
export interface PlannerTurn {
  id: string;
  conversation_id: string;
  /** Which surface asked: the panel's chat, or a new-task wizard session. */
  kind: string;
  /** `new-task` when the turn came from the wizard's description box. */
  mode: string | null;
  ok: boolean;
  error: string | null;
  duration_ms: number;
  /** Time the turn spent waiting on the repo map, which is not model time. */
  index_ms: number;
  /** Spawn → the first record the harness wrote. Null if it never spoke. */
  first_event_ms: number | null;
  harness_ms: number;
  tool_calls: number;
  tool_errors: number;
  /** The tool-call ceiling the turn ran under. Zero when it had none. */
  tool_budget: number;
  /** `steer` when it was told to wrap up, `hard` when it had to be stopped. */
  capped: string | null;
  prompt_chars: number;
  output_chars: number;
  questions: number;
  cards: number;
  started_at: string;
}

/** Where a chat thread's agent runs: the user's checkout or its own worktree. */
export type ThreadEnvironment = "local" | "worktree";

/** One chat thread in the sidebar: a panel conversation plus its list facts. */
export interface ThreadSummary {
  id: string;
  title: string;
  pinned: boolean;
  archived_at: string | null;
  environment: ThreadEnvironment;
  /** Project repo this thread is dedicated to; null is the board's home folder. */
  repo: string | null;
  /** Latest PR opened by a ticket confirmed from this thread, if any. */
  pr_url: string | null;
  created_at: string;
  updated_at: string;
  messages: number;
}

/** Tolerant read of a message's stored tool actions; malformed is no actions. */
function parseMessageActions(raw: string): ChatMessage["actions"] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is { tool: string; label: string; isError?: boolean } =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { tool?: unknown }).tool === "string" &&
        typeof (item as { label?: unknown }).label === "string",
    );
  } catch {
    return [];
  }
}

/** A thread's title is its first user line, capped so the sidebar stays scannable. */
function threadTitleFrom(content: string): string {
  const firstLine = content.split("\n")[0]?.trim() ?? "";
  const capped = firstLine.slice(0, 72).trimEnd();
  return capped || "New thread";
}

/** A reusable piece of agent guidance. Off skills are kept, just not offered. */
export interface Skill {
  name: string;
  text: string;
  /** The GitHub link it was loaded from, or '' when it was typed in. */
  source: string;
  enabled: boolean;
}

export interface NewSkill {
  name: string;
  text: string;
  source?: string;
  enabled?: boolean;
}

export interface SkillPatch {
  text?: string;
  enabled?: boolean;
}

type Row = Record<string, unknown>;

function toSkill(row: Row): Skill {
  return {
    name: String(row.name),
    text: String(row.body ?? ""),
    source: String(row.source ?? ""),
    enabled: Number(row.enabled) === 1,
  };
}

function toProfile(row: Row): AgentProfile {
  return {
    name: String(row.name),
    model: String(row.model ?? ""),
    harness: String(row.harness ?? ""),
    thinking: parseThinkingLevel(String(row.thinking)) ?? "low",
    touchesRepo: Number(row.touches_repo) === 1,
    extraPrompt: String(row.extra_prompt ?? ""),
  };
}

function toTicket(row: Row): Ticket {
  return {
    id: String(row.id),
    title: String(row.title),
    goal: String(row.goal),
    out_of_scope: String(row.out_of_scope),
    acceptance: String(row.acceptance),
    likely_files: JSON.parse(String(row.likely_files)) as string[],
    context: parseContext(row.context),
    plan: typeof row.plan === "string" && row.plan.trim() ? row.plan : null,
    attachments: parseAttachments(row.attachments),
    verify: parseVerify(row.verify),
    state: String(row.state) as State,
    profile: row.profile === null ? null : String(row.profile),
    thinking: parseThinkingLevel(row.thinking === null ? null : String(row.thinking)) ?? null,
    model: typeof row.model === "string" && row.model.trim() ? row.model : null,
    planner_harness:
      typeof row.planner_harness === "string" && row.planner_harness.trim()
        ? row.planner_harness
        : null,
    developer_harness:
      typeof row.developer_harness === "string" && row.developer_harness.trim()
        ? row.developer_harness
        : null,
    skills: parseSkills(row.skills),
    blocker_kind: (row.blocker_kind ?? null) as Ticket["blocker_kind"],
    blocker_reason: row.blocker_reason === null ? null : String(row.blocker_reason),
    blocker_unblock: row.blocker_unblock === null ? null : String(row.blocker_unblock),
    blocker_action: row.blocker_action === "edit_agents" ? "edit_agents" : null,
    quick: Number(row.quick) === 1,
    prepare_error: row.prepare_error === null ? null : String(row.prepare_error),
    pr_url: row.pr_url === null || row.pr_url === undefined ? null : String(row.pr_url),
    conversation_id:
      typeof row.conversation_id === "string" && row.conversation_id ? row.conversation_id : null,
    branch: row.branch === null || row.branch === undefined ? null : String(row.branch),
    archived_at:
      row.archived_at === null || row.archived_at === undefined ? null : String(row.archived_at),
    repo: row.repo === null || row.repo === undefined ? null : String(row.repo),
    depends_on: parseContext(row.depends_on),
    merged_at: typeof row.merged_at === "string" ? row.merged_at : null,
    handoff:
      typeof row.handed_off_at === "string" && typeof row.handoff_harness === "string"
        ? {
            harness: row.handoff_harness,
            session: typeof row.handoff_session === "string" ? row.handoff_session : null,
            at: row.handed_off_at,
          }
        : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    confirmed_at: row.confirmed_at === null ? null : String(row.confirmed_at),
  };
}

function hashHandoffToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A malformed column reads as "no skills chosen", never as a crash. */
function parseSkills(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    return skillIds(JSON.parse(value));
  } catch {
    return [];
  }
}

/** A malformed or hostile column reads as "no screenshots", never as a crash. */
function parseAttachments(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    return attachmentPaths(JSON.parse(value)) ?? [];
  } catch {
    return [];
  }
}

/** A malformed or hostile column reads as "no facts", never as a crash. */
function parseContext(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed
          .filter((line): line is string => typeof line === "string")
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function toComment(row: Row): Comment {
  const actions = parseCommentActions(row.actions);
  return {
    id: String(row.id),
    ticket_id: String(row.ticket_id),
    type: String(row.type) as Comment["type"],
    text: String(row.text),
    author: String(row.author),
    blocker_kind:
      row.blocker_kind === "needs_human" || row.blocker_kind === "decision"
        ? row.blocker_kind
        : null,
    created_at: String(row.created_at),
    reply_to: typeof row.reply_to === "string" ? row.reply_to : null,
    run_id: typeof row.run_id === "string" ? row.run_id : null,
    ...(actions ? { actions } : {}),
  };
}

function toAgentRun(row: Row): AgentRunRecord {
  return {
    id: String(row.id),
    ticket_id: String(row.ticket_id),
    state: String(row.state) as AgentRunRecord["state"],
    started_at: String(row.started_at),
    ended_at: row.ended_at === null ? null : String(row.ended_at),
    exit_code: row.exit_code === null ? null : Number(row.exit_code),
    git_status: row.git_status === null ? null : String(row.git_status),
    git_diff: row.git_diff === null ? null : String(row.git_diff),
    error: row.error === null ? null : String(row.error),
    input_tokens:
      row.input_tokens === null || row.input_tokens === undefined ? null : Number(row.input_tokens),
    output_tokens:
      row.output_tokens === null || row.output_tokens === undefined
        ? null
        : Number(row.output_tokens),
    cost: row.cost === null || row.cost === undefined ? null : Number(row.cost),
    attempt: Number(row.attempt) || 1,
    workflow_stage: parseWorkflowStage(row.workflow_stage),
    workflow: parseWorkflow(row.workflow),
    session_id:
      row.session_id === null || row.session_id === undefined ? null : String(row.session_id),
    resume_count: Number(row.resume_count) || 0,
    profile: row.profile === null || row.profile === undefined ? null : String(row.profile),
    harness: row.harness === null || row.harness === undefined ? null : String(row.harness),
    model: row.model === null || row.model === undefined ? null : String(row.model),
    job_source:
      row.job_source === "comment" || row.job_source === "conflict" || row.job_source === "check"
        ? row.job_source
        : "ticket",
    job_prompt:
      row.job_prompt === null || row.job_prompt === undefined ? null : String(row.job_prompt),
    job_system_prompt:
      row.job_system_prompt === null || row.job_system_prompt === undefined
        ? null
        : String(row.job_system_prompt),
    result_report: parseResult(row.result_report),
    command_evidence: parseCommandEvidence(row.command_evidence),
  };
}

function parseResult(value: unknown): RunResult | null {
  try {
    const parsed = normaliseRunResult(JSON.parse(String(value)));
    return parsed.ok ? parsed.report : null;
  } catch {
    return null;
  }
}

function parseCommandEvidence(value: unknown): CommandEvidence[] {
  try {
    const rows: unknown = JSON.parse(String(value));
    if (!Array.isArray(rows)) return [];
    return rows
      .filter(
        (row): row is CommandEvidence =>
          row &&
          typeof row.id === "string" &&
          typeof row.command === "string" &&
          ["passed", "failed"].includes(row.outcome) &&
          (typeof row.revision === "string" || row.revision === null),
      )
      .slice(-64);
  } catch {
    return [];
  }
}

function parseWorkflowStage(value: unknown): WorkflowStage | null {
  return typeof value === "string" && isWorkflowStage(value) ? value : null;
}

/** A malformed row reads as "no snapshot" rather than taking the board down. */
function parseWorkflow(value: unknown): StageWorkflow | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = normaliseWorkflow(JSON.parse(value));
    return parsed.ok ? parsed.workflow : null;
  } catch {
    return null;
  }
}

function parseChecks(value: unknown): StageWorkflow["checks"] {
  if (typeof value !== "string") return [];
  try {
    const parsed = normaliseWorkflow({
      checks: JSON.parse(value),
      notes: "",
      askFirst: [],
    });
    return parsed.ok ? parsed.workflow.checks : [];
  } catch {
    return [];
  }
}

function parseAskFirst(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    const parsed = normaliseWorkflow({
      checks: [],
      notes: "",
      askFirst: JSON.parse(value),
    });
    return parsed.ok ? parsed.workflow.askFirst : [];
  } catch {
    return [];
  }
}

export interface NewTicket {
  title: string;
  goal?: string;
  out_of_scope?: string;
  acceptance?: string;
  likely_files?: string[];
  context?: string[];
  plan?: string | null;
  attachments?: string[];
  verify?: VerifyCheck[];
  state?: State;
  profile?: string | null;
  thinking?: ThinkingLevel | null;
  model?: string | null;
  planner_harness?: string | null;
  developer_harness?: string | null;
  /** Skill ids, or the card's `{ id, name }` pairs. */
  skills?: unknown;
  /** A quick ticket may be parked in Todo until its spec is complete. */
  quick?: boolean;
  /** An added repository's name, or null/absent for the home repo. */
  repo?: string | null;
  /** Ids of the tickets that must be merged before this one is queued. */
  depends_on?: string[];
  /** Chat thread the ticket was confirmed from; stamps the PR link back to it. */
  conversation_id?: string | null;
}

/**
 * Thin persistence layer. It owns the schema and the state machine; it does not
 * know about HTTP, React, or agents.
 */
/** What `zelio reset` reports, and what it deletes. */
export interface BoardCounts {
  tickets: number;
  comments: number;
  messages: number;
  conversations: number;
}

/** A write's first answer, kept long enough for a client to retry into it. */
export interface IdempotencyRecord {
  key: string;
  method: string;
  path: string;
  status: number;
  headers: Record<string, string>;
  body: string;
  created_at: string;
}

export class ZelioDb {
  private readonly db: DatabaseSync;
  private readonly listeners = new Set<(event: BoardEvent) => void>();

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON");
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL");
    for (const migration of MIGRATIONS) this.db.exec(migration);

    // Databases created before these columns existed still have to open. The
    // guard makes the ALTER idempotent: SQLite has no ADD COLUMN IF NOT EXISTS.
    this.ensureColumn("tickets", "attachments", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("tickets", "context", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("tickets", "plan", "TEXT");
    this.ensureColumn("tickets", "quick", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("tickets", "thinking", "TEXT");
    this.ensureColumn("tickets", "model", "TEXT");
    this.ensureColumn("tickets", "blocker_action", "TEXT");
    this.ensureColumn("tickets", "planner_harness", "TEXT");
    this.ensureColumn("tickets", "developer_harness", "TEXT");
    this.ensureColumn("tickets", "skills", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("tickets", "prepare_error", "TEXT");
    this.ensureColumn("tickets", "pr_url", "TEXT");
    this.ensureColumn("tickets", "conversation_id", "TEXT");
    this.ensureColumn("tickets", "branch", "TEXT");
    this.ensureColumn("tickets", "archived_at", "TEXT");
    this.ensureColumn("tickets", "verify", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("tickets", "repo", "TEXT");
    this.ensureColumn("tickets", "handoff_harness", "TEXT");
    this.ensureColumn("tickets", "handoff_session", "TEXT");
    this.ensureColumn("tickets", "handed_off_at", "TEXT");
    this.ensureColumn("tickets", "handoff_token", "TEXT");
    this.ensureColumn("tickets", "depends_on", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("tickets", "merged_at", "TEXT");
    this.ensureColumn("conversations", "summary", "TEXT");
    this.ensureColumn("conversations", "summary_from", "TEXT");
    this.ensureColumn("conversations", "kind", "TEXT NOT NULL DEFAULT 'panel'");
    this.ensureColumn("conversations", "planner_harness", "TEXT");
    this.ensureColumn("conversations", "planner_model", "TEXT");
    this.ensureColumn("conversations", "title", "TEXT");
    this.ensureColumn("conversations", "pinned", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("conversations", "archived_at", "TEXT");
    this.ensureColumn("conversations", "environment", "TEXT NOT NULL DEFAULT 'local'");
    this.ensureColumn("conversations", "repo", "TEXT");
    this.ensureColumn("orchestrator_messages", "kind", "TEXT NOT NULL DEFAULT 'message'");
    this.ensureColumn("orchestrator_messages", "duration_ms", "INTEGER");
    this.ensureColumn("orchestrator_messages", "actions", "TEXT");
    this.ensureColumn("comments", "blocker_kind", "TEXT");
    this.ensureColumn("comments", "reply_to", "TEXT");
    this.ensureColumn("comments", "run_id", "TEXT");
    this.ensureColumn("comments", "actions", "TEXT");
    this.ensureColumn("agent_runs", "attempt", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("agent_runs", "input_tokens", "INTEGER");
    this.ensureColumn("agent_runs", "output_tokens", "INTEGER");
    this.ensureColumn("agent_runs", "cost", "REAL");
    this.ensureColumn("agent_runs", "session_id", "TEXT");
    this.ensureColumn("agent_runs", "resume_count", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("agent_runs", "profile", "TEXT");
    this.ensureColumn("agent_runs", "harness", "TEXT");
    this.ensureColumn("agent_runs", "model", "TEXT");
    this.ensureColumn("agent_runs", "job_source", "TEXT NOT NULL DEFAULT 'ticket'");
    this.ensureColumn("agent_runs", "job_prompt", "TEXT");
    this.ensureColumn("agent_runs", "job_system_prompt", "TEXT");
    this.ensureColumn("agent_runs", "result_report", "TEXT");
    this.ensureColumn("agent_runs", "command_evidence", "TEXT");
    this.ensureColumn("agent_runs", "workflow_stage", "TEXT");
    this.ensureColumn("agent_runs", "workflow", "TEXT");
    this.ensureColumn("planner_turns", "tool_budget", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("planner_turns", "capped", "TEXT");
    this.ensureColumn("planner_turns", "output", "TEXT");

    this.seedProfiles();
  }

  /**
   * Seed once, then leave the rows alone: a restart must not undo an edit, and
   * `INSERT OR IGNORE` keeps this idempotent. `resetProfiles()` is the explicit
   * way back to these values.
   */
  private seedProfiles(): void {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO agent_profiles
         (name, model, harness, thinking, touches_repo, extra_prompt, position)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    Object.values(PROFILES).forEach((profile, position) => {
      insert.run(
        profile.name,
        profile.model,
        profile.harness,
        profile.thinking,
        profile.touchesRepo ? 1 : 0,
        profile.extraPrompt,
        position,
      );
    });
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (columns.some((item) => item.name === column)) return;
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  close(): void {
    this.db.close();
  }

  /** The board subscribes to this; the server fans it out as a content-free tick. */
  onChange(listener: (event: BoardEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The persisted revision. A board that has never changed is 0. Any listener
   * that sees a higher number can refetch the snapshot; equal means 304.
   */
  revision(): number {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'board_rev'").get() as
      | { value: string }
      | undefined;
    return row ? Number(row.value) || 0 : 0;
  }

  /** Bumped on every board write, before listeners run. */
  private nextRevision(): number {
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES ('board_rev', '1')
         ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
      )
      .run();
    return this.revision();
  }

  private emit(event: BoardEvent): void {
    this.nextRevision();
    for (const listener of this.listeners) listener(event);
  }

  getIdempotency(key: string): IdempotencyRecord | null {
    const row = this.db.prepare("SELECT * FROM idempotency_keys WHERE key = ?").get(key) as
      | Row
      | undefined;
    if (!row) return null;
    let headers: Record<string, string> = {};
    try {
      const parsed: unknown = JSON.parse(String(row.headers ?? "{}"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        headers = Object.fromEntries(
          Object.entries(parsed as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        );
      }
    } catch {
      headers = {};
    }
    return {
      key: String(row.key),
      method: String(row.method),
      path: String(row.path),
      status: Number(row.status),
      headers,
      body: String(row.body ?? ""),
      created_at: String(row.created_at),
    };
  }

  saveIdempotency(record: IdempotencyRecord): void {
    this.db
      .prepare(
        `INSERT INTO idempotency_keys (key, method, path, status, headers, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .run(
        record.key,
        record.method,
        record.path,
        record.status,
        JSON.stringify(record.headers),
        record.body,
        record.created_at,
      );
  }

  pruneIdempotency(before: string): void {
    this.db.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").run(before);
  }

  /** Comment counts for board cards, including tickets whose timeline is unopened. */
  ticketCommentCounts(): Record<string, number> {
    const rows = this.db
      .prepare("SELECT ticket_id, count(*) AS count FROM comments GROUP BY ticket_id")
      .all() as { ticket_id: string; count: number }[];
    return Object.fromEntries(rows.map((row) => [row.ticket_id, row.count]));
  }

  listTickets(): Ticket[] {
    const rows = this.db
      .prepare("SELECT * FROM tickets WHERE archived_at IS NULL ORDER BY created_at ASC, id ASC")
      .all() as Row[];
    return rows.map(toTicket);
  }

  /**
   * The cards Complete took off the board. They keep every field they had, so
   * ⌘K can still reach one and the drawer can read it as a record.
   */
  listArchivedTickets(): Ticket[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM tickets WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, id ASC",
      )
      .all() as Row[];
    return rows.map(toTicket);
  }

  getTicket(id: string): Ticket | null {
    const row = this.db.prepare("SELECT * FROM tickets WHERE id = ?").get(id) as Row | undefined;
    return row ? toTicket(row) : null;
  }

  /** In seed order, so the Agents page is stable across loads. */
  listProfiles(): AgentProfile[] {
    const rows = this.db
      .prepare("SELECT * FROM agent_profiles ORDER BY position ASC, name ASC")
      .all() as Row[];
    return rows.map(toProfile);
  }

  getProfile(name: string): AgentProfile | null {
    const row = this.db.prepare("SELECT * FROM agent_profiles WHERE name = ?").get(name) as
      | Row
      | undefined;
    return row ? toProfile(row) : null;
  }

  /** Edits the half a person owns; the permissions stay as seeded. */
  updateProfile(name: string, patch: ProfilePatch): AgentProfile | null {
    const current = this.getProfile(name);
    if (!current) return null;
    const next: AgentProfile = { ...current, ...patch };
    this.db
      .prepare(
        `UPDATE agent_profiles SET model = ?, harness = ?, thinking = ?, extra_prompt = ?
         WHERE name = ?`,
      )
      .run(next.model, next.harness, next.thinking, next.extraPrompt, name);
    return this.getProfile(name);
  }

  /**
   * A machine setup is the new choice of harness, so every profile goes back
   * to following it. Both columns clear together: a harness left pinned would
   * keep sending runs to the old runtime with a model that may not exist there.
   * Thinking and extra prompts are not runtime choices and stay.
   */
  clearProfileRuntimeOverrides(): void {
    this.db.prepare("UPDATE agent_profiles SET model = '', harness = ''").run();
  }

  /** The Agents page's "Reset to seed": every row back to the four defaults. */
  resetProfiles(): AgentProfile[] {
    this.db.exec("DELETE FROM agent_profiles");
    this.seedProfiles();
    return this.listProfiles();
  }

  /** Oldest first, so a skill keeps its place in the list once saved. */
  listSkills(): Skill[] {
    const rows = this.db
      .prepare("SELECT * FROM skills ORDER BY created_at ASC, name ASC")
      .all() as Row[];
    return rows.map(toSkill);
  }

  getSkill(name: string): Skill | null {
    const row = this.db.prepare("SELECT * FROM skills WHERE name = ?").get(name) as Row | undefined;
    return row ? toSkill(row) : null;
  }

  addSkill(input: NewSkill): Skill {
    this.db
      .prepare(
        "INSERT INTO skills (name, body, source, enabled, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        input.name,
        input.text,
        input.source ?? "",
        input.enabled === false ? 0 : 1,
        new Date().toISOString(),
      );
    return this.getSkill(input.name)!;
  }

  /** Edits the text or the enabled switch; the name is the key and stays. */
  updateSkill(name: string, patch: SkillPatch): Skill | null {
    const current = this.getSkill(name);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.db
      .prepare("UPDATE skills SET body = ?, enabled = ? WHERE name = ?")
      .run(next.text, next.enabled ? 1 : 0, name);
    return this.getSkill(name);
  }

  createTicket(input: NewTicket): Ticket {
    const now = new Date().toISOString();
    const state = input.state ?? "proposed";
    const thinking = parseThinkingLevel(input.thinking ?? null) ?? null;
    const model = input.model?.trim() || null;
    const plannerHarness = input.planner_harness?.trim() || null;
    const developerHarness = input.developer_harness?.trim() || null;
    const skills = skillIds(input.skills);
    const ticket: Ticket = {
      id: `T-${randomUUID().slice(0, 8)}`,
      title: input.title,
      goal: input.goal ?? "",
      out_of_scope: input.out_of_scope ?? "",
      acceptance: input.acceptance ?? "",
      likely_files: input.likely_files ?? [],
      context: input.context ?? [],
      plan: input.plan?.trim() || null,
      attachments: input.attachments ?? [],
      verify: normaliseVerify(input.verify),
      state,
      profile: input.profile ?? null,
      thinking,
      model,
      planner_harness: plannerHarness,
      developer_harness: developerHarness,
      skills,
      blocker_kind: null,
      blocker_reason: null,
      blocker_unblock: null,
      quick: input.quick === true,
      prepare_error: null,
      pr_url: null,
      conversation_id: input.conversation_id?.trim() || null,
      branch: null,
      archived_at: null,
      repo: input.repo?.trim() || null,
      depends_on: [...new Set(input.depends_on ?? [])],
      merged_at: null,
      created_at: now,
      updated_at: now,
      confirmed_at: state === "todo" ? now : null,
    };

    this.db
      .prepare(
        `INSERT INTO tickets (id, title, goal, out_of_scope, acceptance, likely_files, context, plan, attachments,
           verify, state, profile, thinking, model, planner_harness, developer_harness, skills, blocker_kind, blocker_reason, blocker_unblock,
           quick, prepare_error, repo, depends_on, conversation_id, created_at, updated_at, confirmed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ticket.id,
        ticket.title,
        ticket.goal,
        ticket.out_of_scope,
        ticket.acceptance,
        JSON.stringify(ticket.likely_files),
        JSON.stringify(ticket.context),
        ticket.plan?.trim() || null,
        JSON.stringify(ticket.attachments),
        JSON.stringify(ticket.verify),
        ticket.state,
        ticket.profile,
        thinking,
        model,
        plannerHarness,
        developerHarness,
        JSON.stringify(skills),
        null,
        null,
        null,
        ticket.quick ? 1 : 0,
        null,
        ticket.repo ?? null,
        JSON.stringify(ticket.depends_on),
        ticket.conversation_id ?? null,
        ticket.created_at,
        ticket.updated_at,
        ticket.confirmed_at,
      );

    this.emit({ type: "ticket_created", ticket });
    return ticket;
  }

  /**
   * Confirm a proposed card. The spec gate is enforced here so no path — API,
   * CLI, or agent — can put an unchecked ticket on the board.
   */
  confirmTicket(id: string, options: { allowIncomplete?: boolean } = {}): Ticket {
    const ticket = this.getTicket(id);
    if (!ticket) throw new TransitionError("proposed", "todo", `no ticket ${id}`);
    if (!canTransition(ticket.state, "todo")) {
      throw new TransitionError(ticket.state, "todo", describeRefusal(ticket.state, "todo"));
    }
    const spec = checkSpec(ticket);
    if (!spec.ok && !options.allowIncomplete) {
      throw new TransitionError(
        ticket.state,
        "todo",
        `spec is incomplete: ${spec.missing.join(", ")}`,
      );
    }
    return this.setState(id, "todo", { confirmed_at: new Date().toISOString() });
  }

  /** Marks a ticket as quick, so a parked spec is picked up by the allocator. */
  markQuick(id: string): Ticket | null {
    const ticket = this.getTicket(id);
    if (!ticket || ticket.quick) return ticket;
    const now = new Date().toISOString();
    this.db.prepare("UPDATE tickets SET quick = 1, updated_at = ? WHERE id = ?").run(now, id);
    const next = { ...ticket, quick: true, updated_at: now };
    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  /**
   * Fills spec fields without moving the card. The prepare pass uses it while
   * the ticket is parked in Todo; existing text is never overwritten by a blank.
   */
  updateSpec(id: string, patch: Partial<SpecFields>, clearPrepareError = true): Ticket | null {
    const ticket = this.getTicket(id);
    if (!ticket) return null;
    const now = new Date().toISOString();
    const next: Ticket = {
      ...ticket,
      goal: patch.goal?.trim() || ticket.goal,
      out_of_scope: patch.out_of_scope?.trim() || ticket.out_of_scope,
      acceptance: patch.acceptance?.trim() || ticket.acceptance,
      likely_files: patch.likely_files?.length ? patch.likely_files : ticket.likely_files,
      verify: patch.verify !== undefined ? normaliseVerify(patch.verify) : ticket.verify,
      context: patch.context?.length ? [...patch.context] : (ticket.context ?? []),
      plan: patch.plan?.trim() || ticket.plan || null,
      prepare_error: clearPrepareError ? null : ticket.prepare_error,
      updated_at: now,
    };
    this.db
      .prepare(
        `UPDATE tickets SET goal = ?, out_of_scope = ?, acceptance = ?, likely_files = ?, verify = ?, context = ?, plan = ?,
           prepare_error = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        next.goal,
        next.out_of_scope,
        next.acceptance,
        JSON.stringify(next.likely_files),
        JSON.stringify(next.verify),
        JSON.stringify(next.context),
        next.plan ?? null,
        next.prepare_error ?? null,
        next.updated_at,
        id,
      );
    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  /** The prepare pass failed; keep the reason on the card for the next pass and the person. */
  setPrepareError(id: string, error: string | null): Ticket | null {
    const ticket = this.getTicket(id);
    if (!ticket) return null;
    const now = new Date().toISOString();
    const next = { ...ticket, prepare_error: error, updated_at: now };
    this.db
      .prepare("UPDATE tickets SET prepare_error = ?, updated_at = ? WHERE id = ?")
      .run(error, now, id);
    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  /** What a ticket waits on, for cards split from one another after they exist. */
  setDependencies(id: string, dependsOn: string[]): Ticket | null {
    const ticket = this.getTicket(id);
    if (!ticket) return null;
    const now = new Date().toISOString();
    const next = { ...ticket, depends_on: [...new Set(dependsOn)], updated_at: now };
    this.db
      .prepare("UPDATE tickets SET depends_on = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(next.depends_on), now, id);
    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  /**
   * A PR is a fact about the ticket, not a line in its chat. Storing it lets the
   * drawer, the reviewer prompt and the merge watcher read one URL instead of
   * each of them parsing comments.
   */
  setPullRequest(id: string, url: string | null): Ticket | null {
    const ticket = this.getTicket(id);
    if (!ticket || (ticket.pr_url ?? null) === url) return ticket;
    const now = new Date().toISOString();
    const next = { ...ticket, pr_url: url, updated_at: now };
    this.db.prepare("UPDATE tickets SET pr_url = ?, updated_at = ? WHERE id = ?").run(url, now, id);
    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  /**
   * The branch is a fact about the checkout, so it is written once, when the
   * checkout is made. A later start reads the branch the checkout is on and
   * leaves the recorded one alone: renaming it would lose the review surface.
   */
  setBranch(id: string, branch: string): Ticket | null {
    const ticket = this.getTicket(id);
    const name = branch.trim();
    if (!ticket || !name || ticket.branch) return ticket;
    const now = new Date().toISOString();
    const next = { ...ticket, branch: name, updated_at: now };
    this.db
      .prepare("UPDATE tickets SET branch = ?, updated_at = ? WHERE id = ?")
      .run(name, now, id);
    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  /**
   * Moves the ticket to `handed_off` and records who has it, in one statement:
   * a token that outlived its state, or a state with no token, would be a card
   * nobody can write to or one an old agent still can.
   */
  handOff(id: string, input: { harness: string; session: string | null; token: string }): Ticket {
    const ticket = this.getTicket(id);
    if (!ticket) throw new TransitionError("todo", "handed_off", `no ticket ${id}`);
    if (!canTransition(ticket.state, "handed_off")) {
      throw new TransitionError(
        ticket.state,
        "handed_off",
        describeRefusal(ticket.state, "handed_off"),
      );
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE tickets SET state = 'handed_off', blocker_kind = NULL, blocker_reason = NULL,
           blocker_unblock = NULL, blocker_action = NULL, handoff_harness = ?, handoff_session = ?, handed_off_at = ?,
           handoff_token = ?, updated_at = ? WHERE id = ?`,
      )
      .run(input.harness, input.session, now, hashHandoffToken(input.token), now, id);
    const next = this.getTicket(id) as Ticket;
    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  /** The handed-off agent's token, valid only while the card is still handed off. */
  verifyHandoffToken(id: string, token: string): boolean {
    if (!token) return false;
    const row = this.db.prepare("SELECT state, handoff_token FROM tickets WHERE id = ?").get(id) as
      | Row
      | undefined;
    if (!row || row.state !== "handed_off" || typeof row.handoff_token !== "string") return false;
    const expected = Buffer.from(row.handoff_token);
    const actual = Buffer.from(hashHandoffToken(token));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  transition(id: string, to: State, extra: Partial<Ticket> = {}): Ticket {
    const ticket = this.getTicket(id);
    if (!ticket) throw new TransitionError("todo", to, `no ticket ${id}`);
    return this.setState(id, to, extra);
  }

  private setState(id: string, to: State, extra: Partial<Ticket>): Ticket {
    const ticket = this.getTicket(id);
    if (!ticket) throw new TransitionError("proposed", to, `no ticket ${id}`);
    if (!canTransition(ticket.state, to)) {
      throw new TransitionError(ticket.state, to, describeRefusal(ticket.state, to));
    }

    const now = new Date().toISOString();
    const next: Ticket = {
      ...ticket,
      ...extra,
      state: to,
      updated_at: now,
      // An action belongs to the blocker that named it; any other move drops it.
      blocker_action: to === "blocked" ? (extra.blocker_action ?? null) : null,
    };

    this.db
      .prepare(
        `UPDATE tickets SET state = ?, profile = ?, model = ?, blocker_kind = ?, blocker_reason = ?,
           blocker_unblock = ?, blocker_action = ?, updated_at = ?, confirmed_at = ?, merged_at = ?
         WHERE id = ?`,
      )
      .run(
        next.state,
        next.profile,
        next.model ?? null,
        next.blocker_kind,
        next.blocker_reason,
        next.blocker_unblock,
        next.blocker_action ?? null,
        next.updated_at,
        next.confirmed_at,
        next.merged_at ?? null,
        id,
      );
    // Leaving `handed_off` ends that agent's access; the record of who had it stays.
    if (ticket.state === "handed_off" && to !== "handed_off") {
      this.db.prepare("UPDATE tickets SET handoff_token = NULL WHERE id = ?").run(id);
    }

    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  /** Attached repositories, oldest first. */
  listRepos(): ProjectRepo[] {
    const rows = this.db
      .prepare("SELECT name, root, added_at FROM project_repos ORDER BY added_at ASC, name ASC")
      .all() as Row[];
    return rows.map((row) => ({
      name: String(row.name),
      root: String(row.root),
      added_at: String(row.added_at),
    }));
  }

  addRepo(input: { name: string; root: string }): ProjectRepo {
    const repo: ProjectRepo = {
      name: input.name,
      root: input.root,
      added_at: new Date().toISOString(),
    };
    this.db
      .prepare("INSERT INTO project_repos (name, root, added_at) VALUES (?, ?, ?)")
      .run(repo.name, repo.root, repo.added_at);
    this.emit({ type: "repo_changed", name: repo.name });
    return repo;
  }

  /** Detaches a repository row. Its tickets are the caller's to archive or refuse first. */
  removeRepo(name: string): boolean {
    const result = this.db.prepare("DELETE FROM project_repos WHERE name = ?").run(name);
    if (Number(result.changes) === 0) return false;
    this.emit({ type: "repo_changed", name });
    return true;
  }

  /**
   * Takes every card of one added repository off the board, the same way
   * archiveDone() does: rows, comments and runs stay.
   */
  archiveRepoTickets(name: string): Ticket[] {
    const rows = this.db
      .prepare("SELECT * FROM tickets WHERE repo = ? AND archived_at IS NULL")
      .all(name) as Row[];
    if (rows.length === 0) return [];

    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE tickets SET archived_at = ?, updated_at = ? WHERE repo = ? AND archived_at IS NULL",
      )
      .run(now, now, name);

    const archived = rows.map((row) => {
      const ticket = toTicket(row);
      ticket.archived_at = now;
      ticket.updated_at = now;
      return ticket;
    });
    for (const ticket of archived) this.emit({ type: "ticket_updated", ticket });
    return archived;
  }

  /**
   * Takes every completed card off the board without deleting anything: the
   * rows, their comments and their runs stay, and only listTickets() stops
   * returning them. Done is the only state this touches.
   */
  archiveDone(): Ticket[] {
    const rows = this.db
      .prepare("SELECT * FROM tickets WHERE state = 'done' AND archived_at IS NULL")
      .all() as Row[];
    if (rows.length === 0) return [];

    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE tickets SET archived_at = ?, updated_at = ? WHERE state = 'done' AND archived_at IS NULL",
      )
      .run(now, now);

    const archived = rows.map((row) => {
      const ticket = toTicket(row);
      ticket.archived_at = now;
      ticket.updated_at = now;
      return ticket;
    });
    for (const ticket of archived) this.emit({ type: "ticket_updated", ticket });
    return archived;
  }

  /**
   * Removes a ticket and everything hanging off it. Almost nothing earns this:
   * the board is the record, so a card that simply stopped being interesting is
   * `cancelled`, and one whose work landed is `done`. The one case is a pull
   * request closed without a merge — the card was waiting on a diff that will
   * never exist, so review has nothing left to say about it.
   *
   * The row, its comments and its runs go in one transaction; a surviving
   * comment would be a row pointing at a ticket nobody can open. The worktree is
   * deliberately not this layer's business, and the branch is not either.
   */
  deleteTicket(id: string): Ticket | null {
    const ticket = this.getTicket(id);
    if (!ticket) return null;

    this.db.exec("BEGIN");
    try {
      // Explicit, like reset(): this must not depend on ON DELETE CASCADE being
      // enabled on whichever connection happens to run it.
      this.db.prepare("DELETE FROM comments WHERE ticket_id = ?").run(id);
      this.db
        .prepare(
          "DELETE FROM run_tool_calls WHERE run_id IN (SELECT id FROM agent_runs WHERE ticket_id = ?)",
        )
        .run(id);
      this.db.prepare("DELETE FROM agent_runs WHERE ticket_id = ?").run(id);
      this.db.prepare("DELETE FROM tickets WHERE id = ?").run(id);
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }

    this.emit({ type: "ticket_deleted", ticket });
    return ticket;
  }

  addComment(input: {
    ticket_id: string;
    type: Comment["type"];
    text: string;
    author?: string;
    blocker_kind?: Comment["blocker_kind"];
    reply_to?: string | null;
    run_id?: string | null;
    actions?: CommentActions | null;
  }): Comment {
    const comment: Comment = {
      id: randomUUID(),
      ticket_id: input.ticket_id,
      type: input.type,
      text: input.text,
      author: input.author ?? "orchestrator",
      blocker_kind: input.type === "blocker" ? (input.blocker_kind ?? "decision") : null,
      created_at: new Date().toISOString(),
      reply_to: input.reply_to ?? null,
      run_id: input.run_id ?? null,
      ...(input.actions ? { actions: input.actions } : {}),
    };
    this.db
      .prepare(
        `INSERT INTO comments (id, ticket_id, type, text, author, blocker_kind, created_at, reply_to, run_id, actions)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        comment.id,
        comment.ticket_id,
        comment.type,
        comment.text,
        comment.author,
        comment.blocker_kind,
        comment.created_at,
        comment.reply_to ?? null,
        comment.run_id ?? null,
        input.actions ? JSON.stringify(input.actions) : null,
      );
    this.emit({ type: "comment_added", comment });
    return comment;
  }

  /**
   * Records where a filed issue lives on the comment that offered it. The
   * stored actions are merged, not replaced; a comment with no issue draft has
   * nothing to attach a link to, so it returns null like a missing comment.
   */
  setCommentIssueUrl(commentId: string, url: string): Comment | null {
    const row = this.db.prepare("SELECT * FROM comments WHERE id = ?").get(commentId) as
      | Row
      | undefined;
    if (!row) return null;
    const current = parseCommentActions(row.actions);
    if (!current?.issue) return null;

    const actions: CommentActions = { ...current, issue: { ...current.issue, url } };
    this.db
      .prepare("UPDATE comments SET actions = ? WHERE id = ?")
      .run(JSON.stringify(actions), commentId);
    return toComment({ ...row, actions: JSON.stringify(actions) });
  }

  listComments(ticketId: string): Comment[] {
    const rows = this.db
      .prepare("SELECT * FROM comments WHERE ticket_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(ticketId) as Row[];
    return rows.map(toComment);
  }

  /**
   * The conversation the panel shows. Created on first read so the client never
   * has to deal with "no conversation yet" as a special case.
   *
   * `kind = 'panel'` is not a detail: a new-task wizard session is a conversation
   * too, and it must never become the chat the person is having with the
   * orchestrator — including by being the most recently touched row.
   */
  activeConversation(): Conversation {
    // rowid breaks a millisecond tie in favour of the row inserted last. A new
    // conversation can be minted in the same millisecond as the last message
    // of the old one, and `id DESC` would then pick the wrong chat.
    const row = this.db
      .prepare(
        "SELECT id FROM conversations WHERE kind = 'panel' ORDER BY updated_at DESC, rowid DESC LIMIT 1",
      )
      .get() as { id: string } | undefined;
    if (!row) return this.newConversation();
    return this.readConversation(row.id);
  }

  getConversation(id: string): Conversation | null {
    const row = this.db.prepare("SELECT id FROM conversations WHERE id = ?").get(id) as
      | { id: string }
      | undefined;
    return row ? this.readConversation(row.id) : null;
  }

  newConversation(
    handoff?: { summary: string; from: string },
    kind: ConversationKind = "panel",
    environment: ThreadEnvironment = "local",
    repo: string | null = null,
  ): Conversation {
    const now = new Date().toISOString();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO conversations (id, plan, summary, summary_from, kind, environment, repo, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        null,
        handoff?.summary ?? null,
        handoff?.from ?? null,
        kind,
        environment,
        repo,
        now,
        now,
      );
    return this.readConversation(id);
  }

  /** One wizard session. Never active, never shown in the panel. */
  newTaskConversation(): Conversation {
    return this.newConversation(undefined, "task");
  }

  /**
   * Start a thread from the New thread button. An untouched draft (see
   * `threadSummaries`) is reused — repointed at the requested environment
   * and project — and every other untouched draft is deleted, so clicking
   * New thread and wandering off never stacks up empty threads. A draft
   * that was pinned, renamed, planned, or started is a thread already and
   * is never touched here.
   */
  newThread(environment: ThreadEnvironment = "local", repo: string | null = null): Conversation {
    const pristine = this.threadSummaries()
      .filter((thread) => thread.pristine)
      .map((thread) => thread.summary);
    const reused = pristine[0];
    if (!reused) return this.newConversation(undefined, "panel", environment, repo);
    const now = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      for (const stale of pristine.slice(1)) {
        this.db
          .prepare("DELETE FROM orchestrator_messages WHERE conversation_id = ?")
          .run(stale.id);
        this.db.prepare("DELETE FROM conversations WHERE id = ?").run(stale.id);
      }
      this.db
        .prepare("UPDATE conversations SET environment = ?, repo = ?, updated_at = ? WHERE id = ?")
        .run(environment, repo, now, reused.id);
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
    return this.readConversation(reused.id);
  }

  /**
   * A session the client never received — the turn it was created for failed
   * before returning. Nothing ever displayed this row, so nothing can refer to
   * it; that is what makes deleting it safe where discarding a draft is not.
   */
  deleteConversation(id: string): void {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM orchestrator_messages WHERE conversation_id = ?").run(id);
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  appendMessage(
    role: ChatMessage["role"],
    content: string,
    kind: NonNullable<ChatMessage["kind"]> = "message",
    conversationId?: string,
    /** How long the turn that produced this message worked, when known. */
    durationMs?: number | null,
    /** Tool calls the turn made, stored for the transcript's activity card. */
    actions?: ChatMessage["actions"] | null,
  ): Conversation {
    const id = conversationId ?? this.activeConversation().id;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO orchestrator_messages (id, conversation_id, role, content, kind, duration_ms, actions, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        id,
        role,
        content,
        kind,
        durationMs ?? null,
        actions && actions.length > 0 ? JSON.stringify(actions) : null,
        now,
      );
    // The first user message titles a thread (pi-gui titles on read; storing it
    // means a rename is just an UPDATE, and older threads title the same way).
    if (role === "user") {
      const current = this.db.prepare("SELECT title FROM conversations WHERE id = ?").get(id) as
        | { title: string | null }
        | undefined;
      if (current && !(typeof current.title === "string" && current.title.trim())) {
        const title = threadTitleFrom(content);
        if (title !== "New thread") {
          this.db.prepare("UPDATE conversations SET title = ? WHERE id = ?").run(title, id);
        }
      }
    }
    this.touch(id, now);
    return this.readConversation(id);
  }

  /**
   * The draft plan is part of the record: reloading the panel mid-review has to
   * show the same cards, and a plan nobody confirmed is not a decision.
   */
  setPlan(plan: Conversation["plan"], conversationId?: string): Conversation {
    const id = conversationId ?? this.activeConversation().id;
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE conversations SET plan = ?, updated_at = ? WHERE id = ?")
      .run(plan ? JSON.stringify(plan) : null, now, id);
    return this.readConversation(id);
  }

  setConversationPlannerChoice(
    conversationId: string,
    harness: string | null,
    model: string | null,
  ): Conversation {
    this.db
      .prepare("UPDATE conversations SET planner_harness = ?, planner_model = ? WHERE id = ?")
      .run(harness, model, conversationId);
    return this.readConversation(conversationId);
  }

  /**
   * The summary belongs to the conversation it compresses. It deliberately
   * does not touch updated_at: writing it must not make the old chat active
   * again just as a new one is being minted.
   */
  setSummary(conversationId: string, summary: string, summaryFrom: string | null = null): void {
    this.db
      .prepare("UPDATE conversations SET summary = ?, summary_from = ? WHERE id = ?")
      .run(summary, summaryFrom, conversationId);
  }

  private touch(id: string, at: string): void {
    this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(at, id);
  }

  /**
   * Fork a panel thread: same transcript (durations included), same draft plan,
   * same environment — but a new thread the person can take another way.
   * Wizard sessions are one-shot intakes and never fork. Null for unknown ids.
   */
  forkConversation(id: string): Conversation | null {
    const row = this.db
      .prepare("SELECT * FROM conversations WHERE id = ? AND kind = 'panel'")
      .get(id) as Row | undefined;
    if (!row) return null;
    const source = this.readConversation(id);
    const now = new Date().toISOString();
    const forkId = randomUUID();
    const title = source.title?.trim() ? `${source.title.trim()} (fork)` : null;
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT INTO conversations (id, plan, summary, summary_from, kind, planner_harness, planner_model, title, pinned, environment, repo, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'panel', ?, ?, ?, 0, ?, ?, ?, ?)`,
        )
        .run(
          forkId,
          row.plan ? String(row.plan) : null,
          source.summary ?? null,
          source.summaryFrom ?? null,
          source.plannerHarness ?? null,
          source.plannerModel ?? null,
          title,
          source.environment ?? "local",
          source.repo ?? null,
          now,
          now,
        );
      const insert = this.db.prepare(
        `INSERT INTO orchestrator_messages (id, conversation_id, role, content, kind, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const message of source.messages) {
        insert.run(
          randomUUID(),
          forkId,
          message.role,
          message.content,
          message.kind ?? "message",
          message.durationMs ?? null,
          now,
        );
      }
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
    return this.readConversation(forkId);
  }

  private readConversation(id: string): Conversation {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Row;
    const messages = this.db
      .prepare(
        "SELECT role, content, kind, duration_ms, actions FROM orchestrator_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(id) as {
      role: string;
      content: string;
      kind: string;
      duration_ms: number | null;
      actions: string | null;
    }[];

    return {
      id,
      messages: messages.map((message) => ({
        role: message.role === "user" ? "user" : "assistant",
        content: message.content,
        kind: message.kind === "note" ? "note" : "message",
        ...(typeof message.duration_ms === "number" ? { durationMs: message.duration_ms } : {}),
        ...(message.actions ? { actions: parseMessageActions(message.actions) } : {}),
      })),
      plan: this.readPlan(row.plan),
      kind: row.kind === "task" ? "task" : "panel",
      summary: row.summary === null || row.summary === undefined ? null : String(row.summary),
      summaryFrom:
        row.summary_from === null || row.summary_from === undefined
          ? null
          : String(row.summary_from),
      plannerHarness:
        typeof row.planner_harness === "string" && row.planner_harness.trim()
          ? row.planner_harness
          : null,
      plannerModel:
        typeof row.planner_model === "string" && row.planner_model.trim()
          ? row.planner_model
          : null,
      title: typeof row.title === "string" && row.title.trim() ? row.title : null,
      pinned: row.pinned === 1 || row.pinned === true,
      archivedAt: typeof row.archived_at === "string" && row.archived_at ? row.archived_at : null,
      environment: row.environment === "worktree" ? "worktree" : "local",
      repo: typeof row.repo === "string" && row.repo ? row.repo : null,
    };
  }

  /**
   * Every panel thread with its sidebar summary, plus whether it is
   * pristine: never started (no messages, no plan, no summary, no ticket
   * linked) and never touched on purpose (no stored title, not pinned, not
   * archived). A pristine thread is a New-click that went nowhere;
   * `listThreads` hides them and `newThread` reuses and prunes them.
   */
  private threadSummaries(): { summary: ThreadSummary; pristine: boolean }[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.title, c.pinned, c.archived_at, c.environment, c.repo,
                (SELECT pr_url FROM tickets t WHERE t.conversation_id = c.id AND t.pr_url IS NOT NULL ORDER BY t.updated_at DESC LIMIT 1) AS pr_url,
                c.created_at, c.updated_at,
                (c.plan IS NOT NULL) AS has_plan,
                (c.summary IS NOT NULL) AS has_summary,
                (SELECT COUNT(*) FROM tickets t WHERE t.conversation_id = c.id) AS links,
                (SELECT COUNT(*) FROM orchestrator_messages m WHERE m.conversation_id = c.id) AS messages
         FROM conversations c
         WHERE c.kind = 'panel'
         ORDER BY c.pinned DESC, c.updated_at DESC, c.rowid DESC`,
      )
      .all() as Row[];
    const firstUser = this.db.prepare(
      "SELECT content FROM orchestrator_messages WHERE conversation_id = ? AND role = 'user' ORDER BY created_at ASC, rowid ASC LIMIT 1",
    );
    return rows.map((row) => {
      const stored = typeof row.title === "string" && row.title.trim() ? row.title.trim() : null;
      const first = firstUser.get(String(row.id)) as { content: string } | undefined;
      const pinned = row.pinned === 1 || row.pinned === true;
      const archived_at =
        typeof row.archived_at === "string" && row.archived_at ? row.archived_at : null;
      const messages = Number(row.messages ?? 0);
      const pristine =
        messages === 0 &&
        !row.has_plan &&
        !row.has_summary &&
        Number(row.links ?? 0) === 0 &&
        !stored &&
        !pinned &&
        !archived_at;
      return {
        summary: {
          id: String(row.id),
          title: stored ?? (first ? threadTitleFrom(first.content) : "New thread"),
          pinned,
          archived_at,
          environment: row.environment === "worktree" ? "worktree" : "local",
          repo: typeof row.repo === "string" && row.repo ? row.repo : null,
          pr_url: typeof row.pr_url === "string" && row.pr_url ? row.pr_url : null,
          created_at: String(row.created_at),
          updated_at: String(row.updated_at),
          messages,
        },
        pristine,
      };
    });
  }

  /**
   * The sidebar's view of a panel conversation. Wizard (`task`) sessions are
   * drafts in progress, never threads a person manages, so they never list;
   * neither do pristine threads — a thread lists once it has started, or
   * once a person pins, renames, or archives it on purpose.
   */
  listThreads(): ThreadSummary[] {
    return this.threadSummaries()
      .filter((thread) => !thread.pristine)
      .map((thread) => thread.summary);
  }

  /** Rename / pin / archive one thread. Null when the id is not a thread. */
  setThreadMeta(
    id: string,
    patch: {
      title?: string;
      pinned?: boolean;
      archived?: boolean;
      environment?: ThreadEnvironment;
      /** Project this thread acts on; null re-points it at the home folder. */
      repo?: string | null;
    },
  ): ThreadSummary | null {
    const row = this.db
      .prepare("SELECT id FROM conversations WHERE kind = 'panel' AND id = ?")
      .get(id) as { id: string } | undefined;
    if (!row) return null;
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    if (patch.title !== undefined) {
      sets.push("title = ?");
      values.push(patch.title.trim() ? patch.title.trim() : null);
    }
    if (patch.pinned !== undefined) {
      sets.push("pinned = ?");
      values.push(patch.pinned ? 1 : 0);
    }
    if (patch.environment !== undefined) {
      sets.push("environment = ?");
      values.push(patch.environment);
    }
    if (patch.repo !== undefined) {
      sets.push("repo = ?");
      values.push(patch.repo);
    }
    if (patch.archived !== undefined) {
      sets.push("archived_at = ?");
      values.push(patch.archived ? new Date().toISOString() : null);
    }
    if (sets.length > 0) {
      this.db
        .prepare(`UPDATE conversations SET ${sets.join(", ")} WHERE id = ?`)
        .run(...values, id as string);
    }
    // Read unfiltered: a repo/environment-only patch on a pristine thread
    // still owes the caller its summary, even though it does not list yet.
    return this.threadSummaries().find((thread) => thread.summary.id === id)?.summary ?? null;
  }

  /**
   * A draft was stored before cards had ids, and a plan is not a schema you can
   * migrate lazily at write time: every read has to be usable. A card without
   * an id gets `""`, which the next turn replaces with a real one.
   */
  private readPlan(raw: unknown): Conversation["plan"] {
    if (raw === null || raw === undefined) return null;

    const plan = JSON.parse(String(raw)) as NonNullable<Conversation["plan"]>;
    return {
      ...plan,
      cards: (plan.cards ?? []).map((card: Partial<DraftCard>) =>
        Object.assign({}, card, { id: String(card.id ?? "") }),
      ) as DraftCard[],
    };
  }

  /**
   * A row per process. `session` carries the conversation forward: a resuming
   * run is given the id it already had, a fresh one gets its own id so there is
   * always something for the next restart to open.
   */
  startAgentRun(
    ticketId: string,
    attempt = 1,
    snapshot: { stage: WorkflowStage; workflow: StageWorkflow } | null = null,
    session: {
      id?: string | null;
      resumeCount?: number;
      profile?: string | null;
      harness?: string | null;
      model?: string | null;
      source?: AgentRunRecord["job_source"];
      prompt?: string;
      systemPrompt?: string | null;
      seedId?: boolean;
    } = {},
  ): AgentRunRecord {
    const workflow = snapshot && hasWorkflow(snapshot.workflow) ? snapshot.workflow : null;
    const run: AgentRunRecord = {
      id: randomUUID(),
      ticket_id: ticketId,
      attempt,
      state: "running",
      started_at: new Date().toISOString(),
      ended_at: null,
      exit_code: null,
      git_status: null,
      git_diff: null,
      error: null,
      input_tokens: null,
      output_tokens: null,
      cost: null,
      workflow_stage: workflow ? (snapshot?.stage ?? null) : null,
      workflow,
      session_id: session.id ?? null,
      resume_count: session.resumeCount ?? 0,
      profile: session.profile ?? null,
      harness: session.harness ?? null,
      model: session.model ?? null,
      job_source: session.source ?? "ticket",
      job_prompt: session.prompt ?? null,
      job_system_prompt: session.systemPrompt ?? null,
    };
    // A fresh run is its own session: the id is written before the process
    // starts, so a crash one second later is still resumable.
    if (!run.session_id && session.seedId !== false) run.session_id = run.id;
    this.db
      .prepare(
        `INSERT INTO agent_runs (id, ticket_id, attempt, state, started_at, ended_at, exit_code,
           git_status, git_diff, error, input_tokens, output_tokens, cost, workflow_stage, workflow,
           session_id, resume_count, profile, harness, model, job_source, job_prompt, job_system_prompt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.ticket_id,
        run.attempt,
        run.state,
        run.started_at,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        run.workflow_stage,
        run.workflow ? JSON.stringify(run.workflow) : null,
        run.session_id,
        run.resume_count,
        run.profile,
        run.harness,
        run.model,
        run.job_source,
        run.job_prompt,
        run.job_system_prompt,
      );
    return run;
  }

  finishAgentRun(
    id: string,
    input: {
      state: AgentRunRecord["state"];
      exit_code: number | null;
      git_status: string | null;
      git_diff: string | null;
      error: string | null;
      input_tokens?: number | null;
      output_tokens?: number | null;
      cost?: number | null;
    },
  ): AgentRunRecord | null {
    this.db
      .prepare(
        `UPDATE agent_runs SET state = ?, ended_at = ?, exit_code = ?, git_status = ?,
           git_diff = ?, error = ?, input_tokens = ?, output_tokens = ?, cost = ? WHERE id = ?`,
      )
      .run(
        input.state,
        new Date().toISOString(),
        input.exit_code,
        input.git_status,
        input.git_diff,
        input.error,
        input.input_tokens ?? null,
        input.output_tokens ?? null,
        input.cost ?? null,
        id,
      );
    return this.getAgentRun(id);
  }

  /**
   * A live total, written while the run is still going. It only touches a run
   * that is still `running`: a finish must be the last word on its own row.
   */
  updateAgentRunTokens(
    id: string,
    tokens: { input: number; output: number },
    cost: number | null = null,
  ): void {
    this.db
      .prepare(
        "UPDATE agent_runs SET input_tokens = ?, output_tokens = ?, cost = ? WHERE id = ? AND state = 'running'",
      )
      .run(tokens.input, tokens.output, cost, id);
  }

  /** Keep the latest measured duration of one check command; a later run replaces it. */
  recordCommandDuration(repo: string | null, command: string, durationMs: number): void {
    this.db
      .prepare(
        `INSERT INTO command_durations (repo, command, duration_ms, measured_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(repo, command) DO UPDATE SET
           duration_ms = excluded.duration_ms, measured_at = excluded.measured_at`,
      )
      .run(repo ?? "", command, Math.max(0, Math.round(durationMs)), new Date().toISOString());
  }

  /** The last measured duration of each command that has one, in milliseconds. */
  commandDurations(repo: string | null, commands: string[]): Map<string, number> {
    const found = new Map<string, number>();
    const read = this.db.prepare(
      "SELECT duration_ms FROM command_durations WHERE repo = ? AND command = ?",
    );
    for (const command of new Set(commands)) {
      const row = read.get(repo ?? "", command) as { duration_ms?: unknown } | undefined;
      if (typeof row?.duration_ms === "number") found.set(command, row.duration_ms);
    }
    return found;
  }

  recordCommandEvidence(id: string, evidence: CommandEvidence[]): void {
    this.db
      .prepare("UPDATE agent_runs SET command_evidence = ? WHERE id = ? AND state = 'running'")
      .run(JSON.stringify(evidence.slice(-64)), id);
  }

  /**
   * Keep one completed tool call of a run. Once the run holds its cap the call
   * is dropped, not paged: the first calls are the evidence, and a runaway loop
   * must not grow the table without bound. Output is kept only for a failure.
   */
  recordToolCall(input: {
    runId: string;
    tool: string;
    detail: string;
    path: string | null;
    state: "done" | "failed";
    blocked: boolean;
    startedAt: number;
    endedAt: number;
    output?: string | null;
  }): boolean {
    const counted = this.db
      .prepare(
        "SELECT count(*) AS n, COALESCE(MAX(seq), 0) AS top FROM run_tool_calls WHERE run_id = ?",
      )
      .get(input.runId) as { n: number; top: number };
    if (counted.n >= MAX_RUN_TOOL_CALLS) return false;

    const output =
      input.state === "failed" && input.output?.trim()
        ? input.output.trim().slice(-MAX_ACTION_OUTPUT)
        : null;
    this.db
      .prepare(
        `INSERT INTO run_tool_calls (run_id, seq, tool, detail, path, state, blocked,
           started_at, ended_at, output)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.runId,
        Number(counted.top) + 1,
        input.tool,
        input.detail,
        input.path,
        input.state,
        input.blocked ? 1 : 0,
        input.startedAt,
        input.endedAt,
        output,
      );
    return true;
  }

  /** Every recorded call of a run, in the order it ran. */
  listToolCalls(runId: string): RunToolCall[] {
    const rows = this.db
      .prepare("SELECT * FROM run_tool_calls WHERE run_id = ? ORDER BY seq ASC")
      .all(runId) as Row[];
    return rows.map((row) => ({
      seq: Number(row.seq),
      tool: String(row.tool),
      detail: String(row.detail ?? ""),
      path: row.path == null ? null : String(row.path),
      state: row.state === "failed" ? "failed" : "done",
      blocked: Number(row.blocked) === 1,
      startedAt: Number(row.started_at),
      endedAt: Number(row.ended_at),
      output: row.output == null ? null : String(row.output),
    }));
  }

  /** Persist the declaration, human report, and ticket move as one transaction. */
  recordAgentResult(runId: string, report: RunResult, text: string): Ticket {
    const run = this.getAgentRun(runId);
    const ticket = run ? this.getTicket(run.ticket_id) : null;
    const to = report.outcome === "ready_for_review" ? "review" : "blocked";
    if (!run || run.state !== "running" || run.result_report || ticket?.state !== "in_progress") {
      throw new Error("the active run cannot accept this result");
    }
    const now = new Date().toISOString();
    const next: Ticket = {
      ...ticket,
      state: to,
      updated_at: now,
      blocker_kind: to === "blocked" ? "decision" : null,
      blocker_reason: to === "blocked" ? (report.reason ?? null) : null,
      blocker_unblock: to === "blocked" ? (report.unblock ?? null) : null,
      blocker_action: null,
    };
    const comment: Comment = {
      id: randomUUID(),
      ticket_id: ticket.id,
      type: to === "review" ? "done" : "blocker",
      text,
      author: run.profile ?? "developer",
      created_at: now,
      blocker_kind: to === "blocked" ? "decision" : null,
      run_id: runId,
      reply_to: null,
    };
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("UPDATE agent_runs SET result_report = ? WHERE id = ?")
        .run(JSON.stringify(report), runId);
      this.db
        .prepare(`INSERT INTO comments (id, ticket_id, type, text, author, blocker_kind, created_at, run_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          comment.id,
          ticket.id,
          comment.type,
          text,
          comment.author,
          comment.blocker_kind,
          now,
          runId,
        );
      this.db
        .prepare(
          `UPDATE tickets SET state = ?, blocker_kind = ?, blocker_reason = ?, blocker_unblock = ?, blocker_action = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(
          next.state,
          next.blocker_kind,
          next.blocker_reason,
          next.blocker_unblock,
          now,
          ticket.id,
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.emit({ type: "comment_added", comment });
    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  /** A harness-created conversation id, written before the process can die. */
  setAgentRunSessionId(id: string, sessionId: string): void {
    this.db
      .prepare("UPDATE agent_runs SET session_id = ? WHERE id = ? AND state = 'running'")
      .run(sessionId, id);
  }

  /**
   * The run ended without moving its ticket. Only the state and the reason are
   * written: the captured status and diff stay, because the work is still there
   * and the person still has to read it.
   */
  markRunStalled(id: string, error: string): AgentRunRecord | null {
    this.db
      .prepare(
        `UPDATE agent_runs SET state = 'stalled', error = COALESCE(error, ?),
           ended_at = COALESCE(ended_at, ?) WHERE id = ?`,
      )
      .run(error, new Date().toISOString(), id);
    return this.getAgentRun(id);
  }

  getAgentRun(id: string): AgentRunRecord | null {
    const row = this.db.prepare("SELECT * FROM agent_runs WHERE id = ?").get(id) as Row | undefined;
    return row ? toAgentRun(row) : null;
  }

  latestAgentRun(ticketId: string): AgentRunRecord | null {
    const row = this.db
      .prepare(
        "SELECT * FROM agent_runs WHERE ticket_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1",
      )
      .get(ticketId) as Row | undefined;
    return row ? toAgentRun(row) : null;
  }

  /**
   * The latest run of every ticket that has one, keyed by ticket id. The board
   * needs one row per card to say what that card last did and cost without
   * opening it; asking per ticket would be a request per card, and a card wants
   * the answer before anyone clicks it.
   */
  latestAgentRuns(): Record<string, AgentRunRecord> {
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_runs AS run
         WHERE run.rowid = (
           SELECT rowid FROM agent_runs WHERE ticket_id = run.ticket_id
           ORDER BY started_at DESC, rowid DESC LIMIT 1
         )`,
      )
      .all() as Row[];

    const runs: Record<string, AgentRunRecord> = {};
    for (const row of rows) {
      const run = toAgentRun(row);
      runs[run.ticket_id] = run;
    }
    return runs;
  }

  /**
   * The latest run that actually left a diff. A reviewer run or a failed spawn
   * can be newer than the developer's run, but it has nothing to show; the
   * changes card still belongs to the run that changed the branch.
   */
  latestAgentRunWithDiff(ticketId: string): AgentRunRecord | null {
    const row = this.db
      .prepare(
        "SELECT * FROM agent_runs WHERE ticket_id = ? AND git_diff IS NOT NULL AND length(git_diff) > 0 ORDER BY started_at DESC, rowid DESC LIMIT 1",
      )
      .get(ticketId) as Row | undefined;
    return row ? toAgentRun(row) : null;
  }

  /**
   * What each ticket's runs cost in total, keyed by ticket id. A ticket whose
   * runs reported no price is absent rather than zero, so the card can say
   * "Cost not reported" instead of "$0.00".
   */
  ticketCostTotals(): Record<string, number> {
    const rows = this.db
      .prepare(
        `SELECT ticket_id, SUM(cost) AS cost FROM agent_runs
         WHERE cost IS NOT NULL GROUP BY ticket_id`,
      )
      .all() as { ticket_id: string; cost: number }[];
    const totals: Record<string, number> = {};
    for (const row of rows) totals[String(row.ticket_id)] = Number(row.cost);
    return totals;
  }

  /** One ticket's summed spend across every run it has, or null if none priced it. */
  ticketCost(ticketId: string): number | null {
    const row = this.db
      .prepare("SELECT SUM(cost) AS cost FROM agent_runs WHERE ticket_id = ? AND cost IS NOT NULL")
      .get(ticketId) as { cost: number | null } | undefined;
    return row?.cost === null || row?.cost === undefined ? null : Number(row.cost);
  }

  /** The board-wide spend behind the Insights tile. Null when no run priced itself. */
  costTotal(): number | null {
    const row = this.db
      .prepare("SELECT SUM(cost) AS cost FROM agent_runs WHERE cost IS NOT NULL")
      .get() as { cost: number | null } | undefined;
    return row?.cost === null || row?.cost === undefined ? null : Number(row.cost);
  }

  /**
   * The board-wide token total, kept for callers that still want it. Null never
   * becomes a guessed number: rows without usage are simply absent from the
   * sum, and a board with no runs at all totals zero.
   */
  tokenTotals(): { input: number; output: number; total: number } {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(input_tokens), 0) AS input,
                COALESCE(SUM(output_tokens), 0) AS output
         FROM agent_runs`,
      )
      .get() as { input: number; output: number };
    const input = Number(row.input);
    const output = Number(row.output);
    return { input, output, total: input + output };
  }

  getRepoIndex(): RepoIndex | null {
    const row = this.db.prepare("SELECT json FROM repo_index WHERE id = 1").get() as
      | { json: string }
      | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.json) as RepoIndex;
    } catch {
      return null;
    }
  }

  listAreaNotes(): AreaNote[] {
    const rows = this.db
      .prepare("SELECT path, hash, head, note, written_at FROM area_notes ORDER BY path")
      .all() as Row[];
    return rows.map((row) => ({
      path: String(row.path),
      hash: String(row.hash),
      head: row.head === null ? null : String(row.head),
      note: String(row.note),
      written_at: String(row.written_at),
    }));
  }

  saveAreaNote(note: AreaNote): void {
    this.db
      .prepare(
        `INSERT INTO area_notes (path, hash, head, note, written_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET hash = excluded.hash, head = excluded.head,
           note = excluded.note, written_at = excluded.written_at`,
      )
      .run(note.path, note.hash, note.head, note.note, note.written_at);
  }

  saveRepoIndex(index: RepoIndex): void {
    this.db
      .prepare(
        `INSERT INTO repo_index (id, head_sha, indexed_at, duration_ms, json) VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET head_sha = excluded.head_sha, indexed_at = excluded.indexed_at,
           duration_ms = excluded.duration_ms, json = excluded.json`,
      )
      .run(index.head, index.indexed_at, index.duration_ms, JSON.stringify(index));
  }

  /**
   * One row per planner turn. Append-only: a turn is a fact that already ended.
   * `output` is what the model wrote, kept only for a turn that failed on it;
   * it stays out of `listPlannerTurns`, so the metrics payload does not carry it.
   */
  recordPlannerTurn(turn: Omit<PlannerTurn, "id">, output: string | null = null): PlannerTurn {
    const row: PlannerTurn = { ...turn, id: randomUUID() };
    const kept =
      output === null || output.length <= MAX_PLANNER_OUTPUT_CHARS
        ? output
        : output.slice(-MAX_PLANNER_OUTPUT_CHARS);
    this.db
      .prepare(
        `INSERT INTO planner_turns (id, conversation_id, kind, mode, ok, error, duration_ms,
           index_ms, first_event_ms, harness_ms, tool_calls, tool_errors, tool_budget, capped,
           prompt_chars, output_chars, questions, cards, started_at, output)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.conversation_id,
        row.kind,
        row.mode,
        row.ok ? 1 : 0,
        row.error,
        row.duration_ms,
        row.index_ms,
        row.first_event_ms,
        row.harness_ms,
        row.tool_calls,
        row.tool_errors,
        row.tool_budget,
        row.capped,
        row.prompt_chars,
        row.output_chars,
        row.questions,
        row.cards,
        row.started_at,
        kept,
      );
    return row;
  }

  /** What the model wrote on a failed turn, or null when nothing was kept. */
  plannerTurnOutput(id: string): string | null {
    const row = this.db.prepare("SELECT output FROM planner_turns WHERE id = ?").get(id) as
      | Row
      | undefined;
    return typeof row?.output === "string" ? row.output : null;
  }

  /** Newest first. The reader only ever wants recent turns. */
  listPlannerTurns(limit = 50): PlannerTurn[] {
    const rows = this.db
      .prepare("SELECT * FROM planner_turns ORDER BY started_at DESC, rowid DESC LIMIT ?")
      .all(limit) as Row[];
    return rows.map((row) => ({
      id: String(row.id),
      conversation_id: String(row.conversation_id),
      kind: String(row.kind),
      mode: row.mode === null ? null : String(row.mode),
      ok: Number(row.ok) === 1,
      error: row.error === null ? null : String(row.error),
      duration_ms: Number(row.duration_ms),
      index_ms: Number(row.index_ms),
      first_event_ms: row.first_event_ms === null ? null : Number(row.first_event_ms),
      harness_ms: Number(row.harness_ms),
      tool_calls: Number(row.tool_calls),
      tool_errors: Number(row.tool_errors),
      tool_budget: Number(row.tool_budget ?? 0),
      capped: row.capped === null || row.capped === undefined ? null : String(row.capped),
      prompt_chars: Number(row.prompt_chars),
      output_chars: Number(row.output_chars),
      questions: Number(row.questions),
      cards: Number(row.cards),
      started_at: String(row.started_at),
    }));
  }

  /**
   * The board-wide knobs, with typed defaults. A malformed stored value falls
   * back instead of taking the board down; the API refuses malformed writes.
   */
  getBoardSettings(): BoardSettings {
    const maxAgents = this.metaValue("max_agents");
    const plannerThinking = this.metaValue("planner_thinking");
    const testsFirstEnabled = this.metaValue("tests_first_enabled");
    const plannerChoiceEnabled = this.metaValue("planner_choice_enabled");
    const plannerHarness = this.metaValue("planner_harness");
    const plannerModel = this.metaValue("planner_model");
    const hiddenModels = this.metaValue("hidden_models");
    return {
      maxAgents: asMaxAgents(maxAgents) ?? DEFAULT_MAX_AGENTS,
      plannerThinking: asPlannerThinking(plannerThinking) ?? DEFAULT_PLANNER_THINKING,
      testsFirstEnabled:
        testsFirstEnabled === "true"
          ? true
          : testsFirstEnabled === "false"
            ? false
            : DEFAULT_TESTS_FIRST_ENABLED,
      plannerChoiceEnabled:
        plannerChoiceEnabled === "true"
          ? true
          : plannerChoiceEnabled === "false"
            ? false
            : DEFAULT_PLANNER_CHOICE_ENABLED,
      ...(plannerHarness ? { plannerHarness } : {}),
      ...(plannerModel !== null ? { plannerModel } : {}),
      ...(hiddenModels
        ? { hiddenModels: JSON.parse(hiddenModels) as Record<string, string[]> }
        : {}),
    };
  }

  setBoardSettings(patch: Partial<BoardSettings>): BoardSettings {
    if (patch.maxAgents !== undefined) {
      this.writeMeta("max_agents", String(patch.maxAgents));
    }
    if (patch.plannerThinking !== undefined) {
      this.writeMeta("planner_thinking", patch.plannerThinking);
    }
    if (patch.testsFirstEnabled !== undefined) {
      this.writeMeta("tests_first_enabled", String(patch.testsFirstEnabled));
    }
    if (patch.plannerChoiceEnabled !== undefined) {
      this.writeMeta("planner_choice_enabled", String(patch.plannerChoiceEnabled));
    }
    if (patch.plannerHarness !== undefined) this.writeMeta("planner_harness", patch.plannerHarness);
    if (patch.plannerModel !== undefined) this.writeMeta("planner_model", patch.plannerModel);
    if (patch.hiddenModels !== undefined)
      this.writeMeta("hidden_models", JSON.stringify(patch.hiddenModels));
    return this.getBoardSettings();
  }

  private metaValue(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      | { value?: unknown }
      | undefined;
    return typeof row?.value === "string" ? row.value : null;
  }

  private writeMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  /**
   * The standing instructions for one stage. A missing row is the empty
   * workflow, which is what makes "never configured" a safe default.
   */
  getStageWorkflow(stage: WorkflowStage): StageWorkflow {
    const row = this.db.prepare("SELECT * FROM stage_workflows WHERE stage = ?").get(stage) as
      | Row
      | undefined;
    if (!row) return emptyWorkflow();

    const checks = parseChecks(row.checks);
    return {
      checks,
      notes: row.notes === null ? "" : String(row.notes),
      askFirst: parseAskFirst(row.ask_first),
    };
  }

  /**
   * Saves a stage's instructions; an empty workflow deletes the row. Returns
   * what is stored, because the client shows that rather than what it sent.
   */
  setStageWorkflow(stage: WorkflowStage, workflow: StageWorkflow): StageWorkflow {
    if (!hasWorkflow(workflow)) {
      this.db.prepare("DELETE FROM stage_workflows WHERE stage = ?").run(stage);
      return emptyWorkflow();
    }

    this.db
      .prepare(
        `INSERT INTO stage_workflows
           (stage, checks, allow_ticket_checks, notes, ask_first, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(stage) DO UPDATE SET checks = excluded.checks,
           notes = excluded.notes,
           ask_first = excluded.ask_first,
           updated_at = excluded.updated_at`,
      )
      .run(
        stage,
        JSON.stringify(workflow.checks),
        1,
        workflow.notes,
        JSON.stringify(workflow.askFirst),
        new Date().toISOString(),
      );
    return this.getStageWorkflow(stage);
  }

  /** Tickets in a state where something is (or is about to be) running. */
  runningTickets(): Ticket[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM tickets WHERE state IN ('queued', 'in_progress') ORDER BY created_at ASC",
      )
      .all() as Row[];
    return rows.map(toTicket);
  }

  /**
   * Empties the board. Throws away the whole record of what happened, which is
   * why the CLI asks first and why it refuses while work is in flight: a
   * worktree on disk with no ticket pointing at it is worse than a bad ticket.
   */
  stats(): BoardCounts {
    return {
      tickets: (this.db.prepare("SELECT count(*) AS n FROM tickets").get() as { n: number }).n,
      comments: (this.db.prepare("SELECT count(*) AS n FROM comments").get() as { n: number }).n,
      messages: (
        this.db.prepare("SELECT count(*) AS n FROM orchestrator_messages").get() as { n: number }
      ).n,
      conversations: (
        this.db.prepare("SELECT count(*) AS n FROM conversations").get() as { n: number }
      ).n,
    };
  }

  reset(): BoardCounts {
    const counts = this.stats();

    this.db.exec("BEGIN");
    try {
      // Explicit, not trusting ON DELETE CASCADE: foreign_keys is per
      // connection and this must not depend on a pragma someone drops later.
      this.db.exec("DELETE FROM comments");
      this.db.exec("DELETE FROM run_tool_calls");
      this.db.exec("DELETE FROM agent_runs");
      this.db.exec("DELETE FROM tickets");
      // The conversation goes with the board: it explains why these tickets
      // exist, so keeping it after deleting them leaves a plan for nothing.
      this.db.exec("DELETE FROM orchestrator_messages");
      this.db.exec("DELETE FROM conversations");
      // Measurements of turns that no longer exist would outlive their subject.
      this.db.exec("DELETE FROM planner_turns");
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }

    // No event: reset runs in its own process, so listeners in a running server
    // would never hear it. An open board clears on reload. The revision still
    // moves, so a cached snapshot from before the reset cannot answer 304.
    this.nextRevision();
    return counts;
  }
}
