import { Hono } from "hono";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import QRCode from "qrcode";
import type { CloudAccount } from "../cloud/account.js";

import {
  normaliseVerify,
  type Comment,
  type NewTicket,
  type SkillPatch,
  type Ticket,
  type ZelioDb,
} from "../db/db.js";
import { checkSkillName, checkSkillText, fetchSkillText, githubSkillLink } from "../skills.js";
import {
  AttachmentError,
  absoluteAttachments,
  attachmentPaths,
  deleteAttachments,
  imageMime,
  readAttachmentImages,
  saveAttachment,
  sniffImage,
  type AttachmentImage,
} from "../attachments.js";
import { MAX_IMAGE_BYTES, MAX_MESSAGE_CHARS, PLAN_TURN_DEADLINE_MS } from "../limits.js";
import { newTaskTurns, summariseTurns } from "../metrics.js";
import {
  ProviderKeyError,
  ProviderSignIns,
  SignInBusyError,
  isKeyId,
  isSignInId,
  saveProviderKey,
  type KeyDeps,
  type SignInDeps,
} from "./provider-auth.js";
import {
  TransitionError,
  canTransition,
  checkSpec,
  describeRefusal,
  reviewEvidence,
  type SpecFields,
  type State,
} from "../db/lifecycle.js";
import {
  MAX_CARDS,
  OrchestratorError,
  EMPTY_TURN_STATS,
  INTAKE_THINKING_CAP,
  assignIds,
  cardVerify,
  fallbackHandoff,
  keepListedModels,
  normaliseCard,
  normaliseQuestions,
  pruneDependencies,
  runOrchestrator,
  summarizeConversation,
  type BoardTicket,
  type TurnStats,
} from "../orchestrator/runtime.js";
import type {
  ChatMessage,
  Conversation,
  DraftCard,
  Handoff,
  Plan,
  PlanAnswer,
  PlanMode,
  ResearchFinding,
  ResearchQuestion,
  DeveloperBrief,
  LinkedBoardBrief,
  TurnStatus,
} from "../orchestrator/types.js";
import { linkedBoardQuestion, runResearch } from "../orchestrator/research.js";
import { SEARCH_QUESTIONS, searchRepo } from "../orchestrator/retrieval.js";
import {
  areaQuestion,
  areasOf,
  noteFindings,
  staleArea,
  type Area,
} from "../orchestrator/area-notes.js";
import { buildCodeMap, type CodeMap } from "../repo/code-map.js";
import { describeRepo, type LinkedBoard } from "../repo/linked-boards.js";
import { ProjectRepoError, validateRepoFolder } from "../repo/project-repos.js";
import { pickRepoFolder } from "./repo-picker.js";
import { buildIndex, readHead, readRepoName, renderBrief, type RepoIndex } from "../repo/index.js";
import {
  RunAlreadyActiveError,
  RunManager,
  type RetryPolicy,
  type RunJob,
} from "../run/manager.js";
import { MergeWatcher } from "../run/merge-watch.js";
import { readPullRequestChecks, type PullRequestCheck } from "../run/pr-checks.js";
import { normaliseRunResult } from "../run/result.js";
import {
  mergeBlockReason,
  mergePullRequest,
  readMergeOptions,
  readPullRequestSnapshot,
  type MergeMethod,
} from "../run/pr-merge.js";
import { parseUnifiedDiff } from "../run/diff.js";
import { pullRequestUrlIn } from "../run/pull-request.js";
import { createIssue, prepareIssue } from "../run/issue.js";
import { hasMentionInstruction, mentionedProfiles } from "../run/mentions.js";
import { HarnessRuntime } from "../run/harness-runtime.js";
import { handoffBrief, handoffCommand, handoffHarness, shellQuote } from "../run/handoff.js";
import { consultLead, type LeadConsultant } from "../run/lead.js";
import { consultWatchdog, type WatchdogConsultant } from "../run/watchdog.js";
import { consultReviewer, type ReviewConsultant } from "../run/auto-review.js";
import type { RetroReviewer } from "../run/retro.js";
import {
  buildCheckFixPrompt,
  buildCommentPrompt,
  buildConflictPrompt,
  buildReviewPrompt,
  COMMENT_AGENT_PROMPT,
  CONFLICT_AGENT_PROMPT,
  REVIEW_AGENT_PROMPT,
  VERIFIED_CODING_AGENT_PROMPT,
} from "../run/prompt.js";
import { listCodexModels } from "../run/codex-client.js";
import {
  HARNESSES,
  checkHarnessAuth,
  checkPiModelAuth,
  detectHarnesses,
  installHarness,
  listHarnessModels,
  modelFitsHarness,
} from "../run/harnesses.js";
import type { ModelList } from "../run/models.js";
import { profileFor, type ProfilePatch } from "../run/profiles.js";
import { readSkills, skillBriefs, skillStoreOf, type SkillStore } from "../run/skills.js";
import { asMaxAgents, asPlannerThinking, type BoardSettings } from "../run/settings.js";
import {
  capThinking,
  parseThinkingLevel,
  THINKING_LEVELS,
  type ThinkingLevel,
} from "../run/thinking.js";
import type { AgentRuntime, RunStatus } from "../run/types.js";
import {
  WORKFLOW_STAGES,
  isWorkflowStage,
  normaliseWorkflow,
  type WorkflowStage,
} from "../run/workflow.js";
import {
  WorktreeError,
  ensureWorktree,
  fetchOrigin,
  retireWorktree,
  worktreePath,
  type Worktree,
} from "../run/worktree.js";
import { stuckReason, unmergedDependencies } from "../run/dependencies.js";
import { createPlanner } from "../orchestrator/codex-session.js";
import { memorySetupStore, type SetupStore } from "../setup/config.js";
import { MAX_AUDIO_BYTES, VoiceError, createVoice, type Voice } from "../voice/index.js";
import { createAuth, type AuthEnv } from "./auth.js";
import { createIdempotency } from "./idempotency.js";
import { capabilitiesFor } from "./principal.js";
import {
  MAX_TERMINAL_COLS,
  MAX_TERMINAL_ROWS,
  MIN_TERMINAL_COLS,
  MIN_TERMINAL_ROWS,
  NoSuchTerminalError,
  TerminalExitedError,
  TerminalLimitError,
  TerminalManager,
} from "./terminal.js";

/** The pass that fills a parked quick ticket's missing spec fields. */
export type PreparePass = (
  ticket: Ticket,
  missing: Array<keyof SpecFields>,
) => Promise<Partial<SpecFields> | DraftCard | null>;

export interface SummaryRequest {
  messages: ChatMessage[];
  plan: Plan | null;
  board: BoardTicket[];
  conversationId: string;
  priorSummary: string | null;
  onStatus?: (status: TurnStatus) => void;
}

/** The live tunnel, as the local Pair phone route sees it. */
export interface PhonePairing {
  pair(): { url: string; expiresAt: string } | null;
  plannerQuestion?: (conversationId: string) => Promise<void>;
  /**
   * Signs this Mac in to Zelio Cloud from the Pair phone dialog. The board runs
   * signed out; a phone is the one feature that needs the cloud, so this is the
   * only place a sign-in starts. "started" means a browser tab is finishing it.
   */
  signIn?: () => Promise<CloudSignIn>;
}

/** What the board's Sign in button gets back. */
export type CloudSignIn =
  | { status: "started" }
  | { status: "signed_in" }
  | { status: "plan_required"; message: string };

/** Runs an intake's research questions as read-only scouts; see `startResearch`. */
export type ResearchRunner = (
  questions: ResearchQuestion[],
  onFinding: (finding: ResearchFinding, done: number, total: number) => void,
  choice?: { command: string; model?: string },
) => Promise<ResearchFinding[]>;

/** Reading a turn started before the person answered. Kept per conversation. */
interface PendingResearch {
  promise: Promise<ResearchFinding[]>;
  done: number;
  total: number;
  choice?: { command: string; model?: string };
  listener?: (done: number, total: number) => void;
}

/** How long a settled reading waits for its answer turn before it is dropped. */
const PENDING_RESEARCH_TTL_MS = 15 * 60_000;
/** How long a harness's model list is trusted before the planner asks again. */
const MODEL_LIST_TTL_MS = 5 * 60_000;

export interface AppOptions {
  db: ZelioDb;
  token: string;
  port: number;
  /** Directory holding the built web app. Missing in tests and in `vite dev`. */
  webRoot?: string;
  /** Repo the orchestrator reads. Defaults to the process cwd. */
  repoRoot?: string;
  /**
   * The `zelio login` account, read per request so a new login or a logout
   * shows on the next read; null when signed out. Absent in tests that do not
   * need one.
   */
  account?: () => Promise<CloudAccount | null>;
  /** Machine-wide board registry, read when an added repo is checked. Defaults to ~/.zelio/boards.json. */
  repoRegistryFile?: string;
  /** Native picker boundary, injectable without opening a desktop dialog in tests. */
  repoPicker?: { available: boolean; pick: () => Promise<string | null> };
  /** Injected in tests so no real CLI login starts and no real pi auth file is written. */
  providerAuth?: { signIn?: SignInDeps; keys?: KeyDeps };
  /** Injected in tests so no subprocess is spawned. */
  plan?: (
    messages: ChatMessage[],
    brief: string,
    draft: Plan | null,
    board: BoardTicket[],
    onStatus?: (status: TurnStatus) => void,
    handoff?: Handoff | null,
    mode?: PlanMode,
    onStats?: (stats: TurnStats) => void,
    attachments?: string[],
    images?: AttachmentImage[],
    thinking?: ThinkingLevel,
    research?: ResearchFinding[],
    timeoutMs?: number,
    linkedBoards?: LinkedBoardBrief[],
    /** The planner model this turn asked for; absent means the saved one. */
    model?: string,
    /** The planner harness this turn asked for; absent means the board's. */
    turnHarness?: string,
  ) => Promise<Plan>;
  /** Injected in tests so the handoff summary does not spawn a subprocess. */
  summarize?: (request: SummaryRequest) => Promise<string>;
  /**
   * The pass that fills a parked quick ticket's missing spec fields. Injected
   * in tests; the default asks the planner for one complete card.
   */
  prepare?: PreparePass;
  /** Alias for callers that name the action rather than the stage. */
  prepareTicket?: PreparePass;
  /** Harness command for both passes. Defaults to ZELIO_HARNESS, then `pi`. */
  harness?: string;
  /** Machine setup. Tests default to pi without reading the home directory. */
  setup?: SetupStore;
  /** Injected model discovery for tests. */
  listModels?: (command: string) => Promise<ModelList>;
  /**
   * Where skills are read from. Defaults to the board's database once it keeps
   * them; tests inject a stub.
   */
  skills?: SkillStore;
  /** Planner thinking level. Defaults to ZELIO_PLANNER_THINKING, then `high`. */
  plannerThinking?: ThinkingLevel;
  /** Tool calls a planning turn may make. Defaults to ZELIO_PLANNER_BUDGET, then 10. */
  plannerToolBudget?: number;
  /** How long the handoff summary gets before the fallback takes over. */
  summaryTimeoutMs?: number;
  /** Injected in tests so ticket runs do not spawn a subprocess. */
  runtime?: AgentRuntime;
  /**
   * The separate manager pass that proposes workflow notes from a finished
   * run's evidence. Absent in tests and when the person turns it off.
   */
  retro?: RetroReviewer;
  /**
   * The stronger model a stuck verified ticket is sent to before the person.
   * Injected in tests; absent otherwise, and then `leadEnabled` decides.
   */
  lead?: LeadConsultant;
  /** Consult the built-in lead on the planner's setup when no `lead` is injected. */
  leadEnabled?: boolean;
  /**
   * Looks over a live developer run and may steer it, or stop it for the lead.
   * Injected in tests; absent otherwise, and then `watchdogEnabled` decides.
   */
  watchdog?: WatchdogConsultant;
  /** Run the built-in watchdog on the planner's setup when no `watchdog` is injected. */
  watchdogEnabled?: boolean;
  /** How often the watchdog reads its signals and how long before it looks anyway; tests shorten them. */
  watchdogTickMs?: number;
  watchdogBackstopMs?: number;
  /**
   * The read-only review between a verified ticket's passing checks and its
   * pull request. Injected in tests; absent otherwise, and then
   * `autoReviewEnabled` decides.
   */
  autoReview?: ReviewConsultant;
  /** Review on the planner's setup (harness, model, thinking) when no `autoReview` is injected. */
  autoReviewEnabled?: boolean;
  /** Passing checks must also fail on the code before the change. Off in tests unless set. */
  redCheckEnabled?: boolean;
  /** A host-level false forces tests-first off; otherwise the board setting applies. */
  testsFirstEnabled?: boolean;
  /** Injected in tests so no scout subprocess is spawned for a linked repo's research. */
  research?: ResearchRunner;
  /** Injected in tests so a new task's reading never runs `git grep` on the real repo. */
  search?: (description: string) => Promise<ResearchFinding[]>;
  /** Injected in tests so a folder's note is written without a model run. */
  areaNote?: (area: Area) => Promise<string | null>;
  /** Write folder notes in the background with the developer model when none is injected. */
  areaNotesEnabled?: boolean;
  /**
   * Read for a new task when nothing is injected: code search for this repo,
   * scouts on the planner's harness for linked repos.
   */
  researchEnabled?: boolean;
  /** Backstop for a ticket run. Defaults to 30 minutes. */
  runTimeoutMs?: number;
  /** How many ticket agents may write to the repo at once. Defaults to 2. */
  maxRunning?: number;
  /** Directory with the `zelio` shim the agent can call from its worktree. */
  agentPath?: string;
  /** GitHub CLI command used to discover a PR after a run. Defaults to `gh`. */
  ghCommand?: string;
  /** How often an active run checks for new commits and a PR. Defaults to 3s. */
  factsPollMs?: number;
  /** How often a running ticket's live token total is stored and published. Defaults to 7s. */
  tokenPublishMs?: number;
  /** Attempts per ticket and the board-wide breaker. See design notes §21. */
  retryPolicy?: Partial<RetryPolicy>;
  /**
   * How often the review column asks `gh` whether a pull request has merged.
   * Defaults to 5s; zero turns the watcher off.
   */
  mergePollMs?: number;
  /** Injected in tests so the index does not touch the real filesystem. */
  index?: () => Promise<RepoIndex>;
  /** Warm the index as soon as the server starts. The CLI asks for it. */
  indexOnStart?: boolean;
  /**
   * How many runs are live, reported whenever that number changes. The CLI
   * holds a sleep assertion on it, so a laptop finishes a long turn without
   * being kept awake between turns.
   */
  onRunsChange?: (running: number) => void;
  /** Injected in tests so dictation never spawns whisper or fetches a model. */
  voice?: Voice;
  /** The Mac's build hash, used by /api/version and the tunnel hello. */
  build?: string;
  /** The running CLI's npm package version, shown by /api/version as cliVersion. */
  cliVersion?: string;
  /** The running tunnel. Absent in tests and when the cloud is not configured. */
  phone?: PhonePairing;
  /** The bottom panel's shells. Injected in tests so they can be disposed. */
  terminals?: TerminalManager;
  /** Called when only the ephemeral turn/run status moved, not the board. */
  onLiveChange?: () => void;
}

const BOARD_COLUMNS: readonly State[] = ["todo", "in_progress", "blocked", "review", "done"];

/** Only strings survive into the database; anything else becomes an empty spec field. */
const asText = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** A pty dimension from the client: absent or invalid is `null`, so a route can judge it. */
const asDimension = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) ? value : null;

/** A card count from the client: anything but a non-negative integer is zero. */
const asCount = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;

/** A RIFF/WAVE container, which is the only thing whisper-cli is given here. */
function isWav(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, false) === 0x52494646 && view.getUint32(8, false) === 0x57415645;
}

/**
 * Which conversation a write was addressed to. Absent means the panel's own
 * chat, which is what every route did before there were two surfaces.
 */
const asConversationId = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/**
 * The two answers a turn can refuse with. Everything else is a real failure and
 * belongs in the log rather than in a status code someone has to interpret.
 */
function turnRefusal(c: Context, cause: unknown) {
  if (cause instanceof AlreadyPlanningError) {
    return c.json({ error: "the orchestrator is already planning" }, 409);
  }
  if (cause instanceof UnknownConversationError) {
    return c.json({ error: "no such conversation" }, 404);
  }
  throw cause;
}

/** A harness id the dialog sent that the server does not know; null when it is fine or absent. */
function unknownHarness(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return id && !HARNESSES.some((harness) => harness.id === id) ? id : null;
}

/**
 * The bottom panel's shells are local only: a pseudoterminal is a shell on the
 * Mac, so the tunnel allowlist does not carry these routes, and the routes
 * refuse a tunnel principal even if one is ever let through by mistake.
 */
function terminalOnly(c: Context<AuthEnv>) {
  if (c.get("principal").kind === "local") return null;
  return c.json({ error: "the terminal is local only", code: "forbidden" }, 403);
}

/** A shell that is gone or has ended is a refusal, not a server failure. */
function terminalRefusal(c: Context<AuthEnv>, cause: unknown) {
  if (cause instanceof NoSuchTerminalError) return c.json({ error: "no such session" }, 404);
  if (cause instanceof TerminalExitedError) {
    return c.json({ error: "the shell has exited", code: "terminal_exited" }, 409);
  }
  if (cause instanceof TerminalLimitError) {
    return c.json({ error: cause.message, code: "terminal_limit" }, 429);
  }
  throw cause;
}

/** A pass never gets less than this, so a late draft still has room to write one card. */
const MIN_PASS_MS = 20_000;

const MAX_MESSAGES = 20;

/** One keystroke, a paste, or a paste of a file: bigger than this is not typing. */
const MAX_TERMINAL_INPUT_CHARS = 64_000;

/** A turn is already in flight, so this one is refused rather than queued. */
class AlreadyPlanningError extends Error {
  constructor() {
    super("the orchestrator is already planning");
    this.name = "AlreadyPlanningError";
  }
}

/** Whatever went wrong, said in one line for the log. */
const describeError = (cause: unknown): string =>
  cause instanceof Error ? cause.message.slice(0, 300) : "the turn failed";

/** The conversation a turn was addressed to is gone, or was never created. */
class UnknownConversationError extends Error {
  constructor(id: string) {
    super(`no conversation ${id}`);
    this.name = "UnknownConversationError";
  }
}

interface ResolvedAnswers {
  /** "person chose …" — written by the server, never by the model. */
  decided: string[];
  /** What the planner reads, appended to the person's own words. */
  block: string;
}

const EMPTY_ANSWERS: ResolvedAnswers = { decided: [], block: "" };
/** Repos one intake may send a scout into; more than this is a project, not a card set. */
const MAX_REPO_SCOUTS = 2;
/** How often an idle board checks whether HEAD moved and the code map needs the new files. */
const CODE_MAP_POLL_MS = 30_000;
/** How long a folder whose note could not be written waits before another try. */
const NOTE_RETRY_MS = 60 * 60_000;

/** Answers as they arrive from the panel: anything unreadable is simply not an answer. */
function asAnswers(value: unknown): PlanAnswer[] {
  if (!Array.isArray(value)) return [];
  const answers: PlanAnswer[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const body = raw as Partial<PlanAnswer>;
    const questionId = asText(body.questionId);
    if (!questionId) continue;
    const optionId = asText(body.optionId);
    const text = asText(body.text);
    answers.push({
      questionId,
      ...(optionId ? { optionId } : {}),
      ...(text ? { text } : {}),
    });
  }
  return answers;
}

/** Absent is `undefined`; present but invalid is `null`, so a route can refuse it. */
function asThinking(value: unknown): ThinkingLevel | null | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? (parseThinkingLevel(value) ?? null) : null;
}

/**
 * An answer is resolved against the questions the person was actually looking
 * at. The model sees the same lines in their turn, but the cards get the record
 * from here, because a model that forgets is exactly what this avoids.
 */
/** Starts the block an answer adds to the person's message; a card's intent line stops at it. */
const ANSWERS_HEADING = "Answers to your questions:";

function resolveAnswers(previous: Plan | null, answers: PlanAnswer[]): ResolvedAnswers {
  const lines: string[] = [];
  const decided: string[] = [];

  for (const answer of answers) {
    const question = previous?.questions.find((item) => item.id === answer.questionId);
    if (!question) continue;
    const option = question.options.find((item) => item.id === answer.optionId);
    const chosen = option?.label ?? asText(answer.text);
    if (!chosen) continue;
    lines.push(`- ${question.text} → ${chosen}`);
    decided.push(option ? `person chose ${option.label}` : `person said: ${chosen}`);
  }

  if (lines.length === 0) return EMPTY_ANSWERS;
  return {
    decided: [...new Set(decided)],
    block: `${ANSWERS_HEADING}\n${lines.join("\n")}`,
  };
}

/** What the planner is told about a linked board: no port, no liveness. */
function briefOf(board: LinkedBoard): LinkedBoardBrief {
  return { name: board.name, root: board.root, description: board.description };
}

/** A decision was made about the plan in front of the person, so it lands on its cards. */
function applyDecided(cards: DraftCard[], decided: string[]): DraftCard[] {
  const out: DraftCard[] = [];
  for (const card of cards) {
    const merged = [...card.decided];
    for (const entry of decided) if (!merged.includes(entry)) merged.push(entry);
    out.push({ ...card, decided: merged });
  }
  return out;
}

export function createApp({
  db,
  token,
  port,
  webRoot,
  repoRoot,
  account,
  providerAuth,
  plan,
  summarize,
  harness,
  setup,
  listModels,
  skills: skillStore,
  plannerThinking,
  plannerToolBudget,
  summaryTimeoutMs,
  runtime,
  runTimeoutMs,
  retro,
  lead,
  leadEnabled,
  watchdog,
  watchdogEnabled,
  watchdogTickMs,
  watchdogBackstopMs,
  autoReview,
  autoReviewEnabled,
  redCheckEnabled,
  testsFirstEnabled,
  research,
  search,
  areaNote,
  areaNotesEnabled,
  researchEnabled,
  maxRunning,
  prepare,
  prepareTicket,
  agentPath,
  ghCommand,
  factsPollMs,
  retryPolicy,
  tokenPublishMs,
  mergePollMs,
  index: indexOverride,
  indexOnStart,
  onRunsChange,
  voice: voiceOverride,
  build: buildOption,
  cliVersion = "unknown",
  phone,
  terminals: terminalOverride,
  onLiveChange,
  repoRegistryFile,
  repoPicker = { available: process.platform === "darwin", pick: pickRepoFolder },
}: AppOptions) {
  const app = new Hono<AuthEnv>();
  const auth = createAuth({ token, port });
  const idempotency = createIdempotency(db);
  const build = buildOption?.trim() || process.env.ZELIO_BUILD_HASH?.trim() || "dev";
  const voice = voiceOverride ?? createVoice();
  const root = repoRoot ?? process.cwd();
  const skills = skillStore ?? skillStoreOf(db);
  const setupStore = setup ?? memorySetupStore({ harness: "pi" });
  const effectiveHarness = (): string =>
    harness?.trim() || process.env.ZELIO_HARNESS?.trim() || setupStore.read().harness || "pi";
  // The planner is the board's: the harness and model the person picked in the
  // New task dialog. The machine setup never chooses a planner.
  const boardPlannerHarness = (): string =>
    db.getBoardSettings().plannerHarness?.trim() || effectiveHarness();
  // A model belongs to the harness it was saved under, so a model picked on
  // another harness never falls back to the saved one.
  const plannerModelFor = (command: string): string => {
    const settings = db.getBoardSettings();
    return command === settings.plannerHarness?.trim() ? (settings.plannerModel ?? "").trim() : "";
  };
  const effectivePlannerModel = (): string => plannerModelFor(boardPlannerHarness());
  // The bottom panel's shells live in the repo root, never in a worktree.
  const terminals = terminalOverride ?? new TerminalManager({ root });
  // Config, not a constant: the person can raise the ceiling while the board
  // runs. An explicit option (tests, a future CLI flag) still wins.
  const maxConcurrentRuns = () => maxRunning ?? db.getBoardSettings().maxAgents;
  // Likewise for the planner: a CLI flag beats the saved choice; the saved
  // choice beats the runtime's env/default.
  const plannerThinkingForTurn = () => plannerThinking ?? db.getBoardSettings().plannerThinking;
  // Reviewer, lead and watchdog run on the planner's setup: the harness, model
  // and thinking the person picked in New task. Only the developer has its own.
  const plannerSetup = (): { command: string; model?: string; thinking: ThinkingLevel } => {
    const model = effectivePlannerModel();
    return {
      command: boardPlannerHarness(),
      ...(model ? { model } : {}),
      thinking: plannerThinkingForTurn(),
    };
  };
  const testsFirstForcedOff = () =>
    testsFirstEnabled === false || process.env.ZELIO_TESTS_FIRST === "off";
  const testsFirstForRun = () => !testsFirstForcedOff() && db.getBoardSettings().testsFirstEnabled;
  const plannerChoiceForRun = () => db.getBoardSettings().plannerChoiceEnabled;
  const prepareOverride = prepare ?? prepareTicket;

  // One planning run at a time. Two in flight would cost twice and race on
  // creating the same cards.
  let planning = false;

  /**
   * What the turn in flight is doing. Ephemeral on purpose: it describes a
   * subprocess that is running right now, so it lives in memory and dies with
   * the turn instead of becoming a row nobody reads.
   */
  let turnStatus: TurnStatus | null = null;
  // The turn's own clock. Stamped here rather than in the panel, so a window
  // opened halfway through a turn still counts the turn.
  let turnStartedAt = 0;
  const turnWatchers = new Set<(status: TurnStatus | null) => void>();
  // Ephemeral state is part of the snapshot's ETag too. A status line that
  // changes without a board write still has to reach a refetching client.
  let liveRev = 0;
  const publish = (status: TurnStatus | null) => {
    liveRev += 1;
    if (status === null) {
      turnStatus = null;
      turnStartedAt = 0;
    } else {
      if (turnStartedAt === 0) turnStartedAt = Date.now();
      turnStatus = { ...status, startedAt: turnStartedAt };
    }
    for (const watcher of turnWatchers) watcher(turnStatus);
    onLiveChange?.();
  };

  const runWatchers = new Set<(status: RunStatus) => void>();
  // Only a change is worth reporting: a token total or a tool label also moves
  // through here, and waking the CLI every seven seconds to re-hold an
  // assertion it already holds is churn, not information.
  let liveRuns = 0;
  const publishRun = (status: RunStatus) => {
    liveRev += 1;
    for (const watcher of runWatchers) watcher(status);
    onLiveChange?.();
    const running = runs.runningCount();
    if (running !== liveRuns) {
      liveRuns = running;
      onRunsChange?.(running);
    }
    // A finished process frees a slot. Ask the allocator for the next ticket,
    // but never derive ticket state from this event.
    if (status.phase !== "running") void scheduleTickets();
  };
  const agentRuntime = runtime ?? new HarnessRuntime({ timeoutMs: runTimeoutMs });
  // Resolved once. A test injects `research`; the CLI turns the scouts on with
  // `researchEnabled`; otherwise an intake never has research to start.
  const researchRunner: ResearchRunner | undefined =
    research ??
    (researchEnabled
      ? (questions, onFinding, choice) =>
          runResearch(questions, {
            runtime: agentRuntime,
            cwd: root,
            cwdFor: (name) => linkedBoards().find((board) => board.name === name)?.root,
            command: choice?.command || effectiveHarness(),
            model: choice ? choice.model || undefined : undefined,
            onFinding,
          })
      : undefined);
  /**
   * The code map, kept against `git HEAD` the way the repo index is. Built when
   * the board starts and refreshed between turns, so a new task's search reads
   * a warm map; a turn that finds HEAD moved waits only for the files that did.
   */
  let codeMap: CodeMap | null = null;
  let mapping: Promise<CodeMap> | null = null;
  const ensureCodeMap = (): Promise<CodeMap> => {
    mapping ??= (async () => {
      try {
        if (!codeMap || codeMap.head !== (await readHead(root))) {
          codeMap = await buildCodeMap(root, codeMap);
        }
        return codeMap;
      } finally {
        mapping = null;
      }
    })();
    return mapping;
  };
  const searcher =
    search ??
    (researchEnabled
      ? async (description: string) => searchRepo(description, { root, map: await ensureCodeMap() })
      : undefined);
  const noteWriter =
    areaNote ??
    (areaNotesEnabled && researchRunner
      ? async (area: Area) => {
          const [finding] = await researchRunner([areaQuestion(area)], () => {});
          const note = finding?.error === null ? finding.answer.trim() : "";
          return note || null;
        }
      : undefined);
  // A folder whose scout failed waits this long before it is tried again.
  const noteFailedAt = new Map<string, number>();
  let noting = false;
  /** At most one note at a time, and never while a person is waiting on a plan. */
  const refreshAreaNote = async (map: CodeMap): Promise<void> => {
    if (!noteWriter || noting || planning) return;
    const now = Date.now();
    const areas = areasOf(map).filter(
      (area) => now - (noteFailedAt.get(area.path) ?? 0) >= NOTE_RETRY_MS,
    );
    const area = staleArea(areas, db.listAreaNotes(), now);
    if (!area) return;
    noting = true;
    try {
      const note = await noteWriter(area);
      if (note) {
        db.saveAreaNote({
          path: area.path,
          hash: area.hash,
          head: map.head,
          note,
          written_at: new Date().toISOString(),
        });
      } else {
        noteFailedAt.set(area.path, Date.now());
      }
    } catch {
      noteFailedAt.set(area.path, Date.now());
    } finally {
      noting = false;
    }
  };
  if (researchEnabled && !search && indexOnStart) {
    void ensureCodeMap().catch(() => undefined);
    // One git call while idle, a rebuild only when an agent's commit moved HEAD,
    // and at most one folder note per tick.
    setInterval(() => {
      if (planning) return;
      void ensureCodeMap()
        .then(refreshAreaNote)
        .catch(() => undefined);
    }, CODE_MAP_POLL_MS).unref();
  }
  /** The reading, plus the notes for the folders its search placed the change in. */
  const withNotes = (findings: ResearchFinding[] | undefined) =>
    findings && [
      ...findings,
      ...noteFindings(
        findings.find((finding) => finding.question === SEARCH_QUESTIONS.where),
        db.listAreaNotes(),
      ),
    ];

  // Readings started by an intake, keyed by the conversation they belong to. The
  // answer turn takes its own; a reading nobody asks for is dropped after a while.
  const pendingResearch = new Map<string, PendingResearch>();

  /** One row per reading, like a planner turn, and a TTL so an unanswered one is dropped. */
  const startReading = (
    conversationId: string,
    total: number,
    read: (reading: PendingResearch) => Promise<ResearchFinding[]>,
    choice?: { command: string; model?: string },
  ): PendingResearch => {
    const startedAt = Date.now();
    const reading: PendingResearch = {
      promise: Promise.resolve([]),
      done: 0,
      total,
      choice,
    };
    // One row per reading, like a planner turn. It never throws.
    const record = (ok: boolean, error: string | null) => {
      try {
        db.recordPlannerTurn({
          conversation_id: conversationId,
          kind: "task",
          mode: "research",
          ok,
          error,
          duration_ms: Date.now() - startedAt,
          index_ms: 0,
          first_event_ms: null,
          harness_ms: Date.now() - startedAt,
          tool_calls: 0,
          tool_errors: 0,
          tool_budget: 0,
          capped: null,
          prompt_chars: 0,
          output_chars: 0,
          questions: total,
          cards: 0,
          started_at: new Date(startedAt).toISOString(),
        });
      } catch {
        // The log is diagnostics only.
      }
    };
    reading.promise = Promise.resolve()
      .then(() => read(reading))
      .then(
        (findings) => {
          record(true, null);
          return findings;
        },
        (cause: unknown) => {
          record(false, describeError(cause));
          return [];
        },
      );
    pendingResearch.set(conversationId, reading);
    void reading.promise.then(() => {
      const timer = setTimeout(() => {
        if (pendingResearch.get(conversationId) === reading) {
          pendingResearch.delete(conversationId);
        }
      }, PENDING_RESEARCH_TTL_MS);
      timer.unref();
    });
    return reading;
  };

  const startResearch = (
    conversationId: string,
    questions: ResearchQuestion[],
    choice?: { command: string; model?: string },
  ): PendingResearch | undefined =>
    researchRunner && questions.length > 0
      ? startReading(
          conversationId,
          questions.length,
          (reading) => runReading(reading, questions),
          choice,
        )
      : undefined;

  /**
   * A new task's reading of this repo: one code search, counted as the three
   * findings it returns. `choice` rides along for the linked-repo scouts an
   * intake may add to the same reading.
   */
  const startSearch = (
    conversationId: string,
    description: string,
    choice?: { command: string; model?: string },
  ): PendingResearch | undefined =>
    searcher
      ? startReading(
          conversationId,
          Object.keys(SEARCH_QUESTIONS).length,
          async (reading) => {
            const findings = await searcher(description);
            reading.done += findings.length;
            reading.listener?.(reading.done, reading.total);
            return findings;
          },
          choice,
        )
      : undefined;

  /** One batch of scouts on a reading; `done` counts across every batch it has. */
  function runReading(
    reading: PendingResearch,
    questions: ResearchQuestion[],
  ): Promise<ResearchFinding[]> {
    return Promise.resolve().then(() =>
      researchRunner!(
        questions,
        () => {
          reading.done += 1;
          reading.listener?.(reading.done, reading.total);
        },
        reading.choice,
      ),
    );
  }

  /**
   * Adds scouts to a reading already under way, for the linked boards the
   * intake named. The answer turn waits for both batches as one reading.
   */
  const extendResearch = (
    conversationId: string,
    questions: ResearchQuestion[],
    choice?: { command: string; model?: string },
  ): void => {
    if (!researchRunner || questions.length === 0) return;
    const reading = pendingResearch.get(conversationId);
    if (!reading) {
      startResearch(conversationId, questions, choice);
      return;
    }
    reading.total += questions.length;
    const extra = runReading(reading, questions).catch(() => [] as ResearchFinding[]);
    reading.promise = Promise.all([reading.promise, extra]).then(([first, second]) => [
      ...first,
      ...second,
    ]);
  };

  /**
   * The project repos on this board, as the planner and the scouts see them.
   * Never throwing: a repo that cannot be read is simply not a candidate.
   */
  function linkedBoards(): LinkedBoard[] {
    try {
      return db.listRepos().map((repo) => ({
        name: repo.name,
        root: repo.root,
        description: describeRepo(repo.root),
        port: 0,
        running: true,
      }));
    } catch {
      return [];
    }
  }

  /** Shows the reading as it goes, and waits for all of it. */
  const awaitReading = async (reading: PendingResearch): Promise<ResearchFinding[]> => {
    const status = (done: number, total: number) =>
      publish({ label: `Reading the repo (${done}/${total})`, tool: "explore" });
    status(reading.done, reading.total);
    reading.listener = status;
    try {
      return await reading.promise;
    } finally {
      reading.listener = undefined;
    }
  };
  const leadConsultant: LeadConsultant | undefined =
    lead ??
    (leadEnabled
      ? (input) => consultLead(input, { runtime: agentRuntime, ...plannerSetup() })
      : undefined);
  const watchdogConsultant: WatchdogConsultant | undefined =
    watchdog ??
    (watchdogEnabled
      ? (input) => consultWatchdog(input, { runtime: agentRuntime, ...plannerSetup() })
      : undefined);
  const reviewConsultant: ReviewConsultant | undefined =
    autoReview ??
    (autoReviewEnabled
      ? (input) => consultReviewer(input, { runtime: agentRuntime, ...plannerSetup() })
      : undefined);
  /**
   * The checkout root a ticket's worktree, branch and merge watch live in: its
   * added repository, or the home repo when it names none. A card whose repo was
   * removed has nowhere to work, so this throws rather than guessing.
   */
  function rootFor(ticket: Ticket): string {
    if (!ticket.repo) return root;
    const repo = db.listRepos().find((item) => item.name === ticket.repo);
    if (!repo) {
      throw new Error(`The repository ${ticket.repo} was removed from this board.`);
    }
    return repo.root;
  }

  /** For cleanup only: a removed repo's checkout is unreachable, so there is nothing to retire. */
  function retireRootFor(ticket: Ticket): string | null {
    try {
      return rootFor(ticket);
    } catch {
      return null;
    }
  }

  const runs = new RunManager(
    db,
    agentRuntime,
    publishRun,
    `http://127.0.0.1:${port}`,
    agentPath,
    ghCommand,
    factsPollMs,
    retryPolicy,
    tokenPublishMs,
    root,
    retro,
    () => ({ harness: effectiveHarness(), model: "" }),
    leadConsultant,
    rootFor,
    reviewConsultant,
    redCheckEnabled ?? false,
    testsFirstForRun,
    skills,
    (command) => harnessModels(command),
    watchdogConsultant
      ? {
          consult: watchdogConsultant,
          ...(watchdogTickMs ? { tickMs: watchdogTickMs } : {}),
          ...(watchdogBackstopMs ? { backstopMs: watchdogBackstopMs } : {}),
        }
      : undefined,
    plannerChoiceForRun,
  );

  /**
   * The ticket's checkout, with its branch recorded on the row the first time.
   * Every path that starts work goes through here: a branch that exists on disk
   * but not on the card is a fact the drawer and the review cannot see.
   */
  async function checkoutFor(ticket: Ticket): Promise<Worktree> {
    // A card that waited for merges has to start from a main that holds them.
    const needsRemote = Boolean(ticket.depends_on?.length);
    if (needsRemote && !ticket.branch) await fetchOrigin(rootFor(ticket));
    const worktree = await ensureWorktree(
      rootFor(ticket),
      ticket.id,
      ticket.title,
      ticket.branch,
      needsRemote,
    );
    if (!ticket.branch) db.setBranch(ticket.id, worktree.branch);
    return worktree;
  }

  // A restart empties the run map, so any ticket that was mid-run comes back
  // claiming `in_progress` with nothing behind it. A run the restart killed is
  // started again as the next attempt in its own worktree; anything else quiet
  // is adopted, because nobody is working on those cards and the board has to
  // say so rather than leave them looking busy. This runs before the first
  // client connects, and the worktree may have to be recreated on disk, so it
  // completes on its own rather than holding up the server.
  void runs.reconcileOrphans((ticketId) => {
    const ticket = db.getTicket(ticketId);
    return ticket ? checkoutFor(ticket) : ensureWorktree(root, ticketId);
  });

  // Observing a merge is not running anything: the card is in `review`, no
  // process is alive, and the only question is whether GitHub finished the
  // step the person owns. The watcher moves the card and retires the checkout
  // and branch; it never merges, so `main` still only changes by a human's hand.
  //
  // A pull request that no longer merges is the one case the board repairs: it
  // starts one run in the ticket's own worktree, which merges main and pushes.
  // The card stays in Review, and the runner never merges the PR or rebases.
  const mergeWatcher = new MergeWatcher({
    db,
    root,
    rootFor,
    ghCommand,
    intervalMs: mergePollMs,
    onMergeabilityChange: () => {
      liveRev += 1;
      onLiveChange?.();
    },
    isBusy: (ticketId) => runs.isRunning(ticketId),
    onSettled: (closed) => {
      noteStuckDependencies(
        closed
          ? { ticket: closed, reason: "its pull request was closed without merging" }
          : undefined,
      );
      void releaseWaiting()
        .then((released) => (released ? scheduleTickets() : undefined))
        .catch(() => {});
    },
    resolveConflict: async (ticket, conflict) => {
      // A repair is a run like any other: it waits for a slot rather than
      // overfilling the board. `null` asks the watcher to try on a later pass.
      if (runs.isRunning(ticket.id) || runs.runningCount() >= maxConcurrentRuns()) return null;

      let worktree: Worktree;
      try {
        worktree = await checkoutFor(ticket);
      } catch {
        return null;
      }
      // Git took a moment; the person may have moved the card since.
      const current = db.getTicket(ticket.id);
      if (!current || current.state !== "review") return null;

      let status: RunStatus;
      try {
        status = await runs.begin(current, worktree, 1, {
          prompt: buildConflictPrompt(current, {
            branch: conflict.baseBranch,
            baseRefOid: conflict.baseRefOid,
            headRefOid: conflict.headRefOid,
          }),
          profile: "developer",
          systemPrompt: CONFLICT_AGENT_PROMPT,
          label: "Resolving a merge conflict",
          // One attempt per main commit, and the card is not In Progress.
          retry: false,
          source: "conflict",
          outsideStage: true,
        });
      } catch {
        return null;
      }
      if (status.phase !== "running") return null;
      return runs.whenSettled(current.id);
    },
  });
  const mergeInFlight = new Set<string>();
  const issueInFlight = new Set<string>();
  if (mergePollMs !== 0) mergeWatcher.start();

  let scheduling: Promise<void> | null = null;
  let scheduleRequested = false;
  let releasing: Promise<unknown> = Promise.resolve();

  /** A board line that is only worth saying once, however many passes see it. */
  function noteOnce(ticketId: string, opening: string, rest: string): void {
    const said = db
      .listComments(ticketId)
      .some((comment) => comment.type === "system" && comment.text.startsWith(opening));
    if (said) return;
    db.addComment({
      ticket_id: ticketId,
      type: "system",
      author: "zelio",
      text: `${opening}${rest}`,
    });
  }

  /**
   * Says on each waiting card that a dependency can no longer merge. The card
   * stays in Todo: starting it anyway is the person's call. `gone` is a ticket
   * just deleted, which only the caller can still name.
   */
  function noteStuckDependencies(gone?: { ticket: Ticket; reason: string }): void {
    for (const ticket of db.listTickets()) {
      if (ticket.state !== "todo") continue;
      for (const id of ticket.depends_on ?? []) {
        const found = db.getTicket(id);
        const removed = gone?.ticket.id === id ? gone : null;
        const reason = found
          ? stuckReason(found)
          : (removed?.reason ?? "it was removed from the board");
        if (!reason) continue;
        const title = (found ?? removed?.ticket)?.title;
        noteOnce(
          ticket.id,
          `Still waiting on ${id}`,
          `${title ? ` "${title}"` : ""}: ${reason}. This ticket will not start on its own.`,
        );
      }
    }
  }

  /** A confirmed card whose every dependency has merged. */
  function readyToRelease(ticket: Ticket): boolean {
    return (
      ticket.state === "todo" &&
      !ticket.archived_at &&
      Boolean(ticket.depends_on?.length) &&
      unmergedDependencies(ticket, (id) => db.getTicket(id)).length === 0 &&
      checkSpec(ticket).ok
    );
  }

  /**
   * Queues every waiting card whose dependencies have merged, once main can be
   * fetched: a run started without the merged work would only end up blocked.
   * Passes run one after another, so two triggers cannot release a card twice.
   */
  function releaseWaiting(): Promise<boolean> {
    const pass = releasing.then(async () => {
      let released = false;
      for (const ticket of db.listTickets()) {
        if (!readyToRelease(ticket)) continue;
        // oxlint-disable-next-line no-await-in-loop
        const fetched = await Promise.resolve()
          .then(() => fetchOrigin(rootFor(ticket)))
          .catch(() => false);
        // The fetch took a moment; the person may have moved the card since.
        const current = db.getTicket(ticket.id);
        if (!current || !readyToRelease(current)) continue;
        if (!fetched) {
          noteOnce(
            current.id,
            "Dependencies merged, but main could not be fetched",
            " from origin. The card stays in Todo and the board will keep trying.",
          );
          continue;
        }
        db.transition(current.id, "queued", { profile: current.profile ?? "developer" });
        db.addComment({
          ticket_id: current.id,
          type: "system",
          author: "zelio",
          text: `Dependencies merged (${(current.depends_on ?? []).join(", ")}). Queued.`,
        });
        released = true;
      }
      return released;
    });
    releasing = pass.catch(() => false);
    return pass;
  }

  /** The card the planner sees while filling a parked ticket's gaps. */
  function draftOf(ticket: Ticket): DraftCard {
    return {
      id: ticket.id,
      title: ticket.title,
      goal: ticket.goal,
      out_of_scope: ticket.out_of_scope,
      acceptance: ticket.acceptance,
      likely_files: [...ticket.likely_files],
      context: [...(ticket.context ?? [])],
      plan: ticket.plan ?? undefined,
      verify: [...ticket.verify],
      rationale: "",
      assumed: [],
      decided: [],
      ...(ticket.thinking ? { thinking: ticket.thinking } : {}),
    };
  }

  function fieldsOf(value: Partial<SpecFields> | DraftCard | null): Partial<SpecFields> {
    if (!value) return {};
    return {
      ...(typeof value.goal === "string" ? { goal: value.goal } : {}),
      ...(typeof value.out_of_scope === "string" ? { out_of_scope: value.out_of_scope } : {}),
      ...(typeof value.acceptance === "string" ? { acceptance: value.acceptance } : {}),
      ...(Array.isArray(value.likely_files) ? { likely_files: value.likely_files } : {}),
      ...(Array.isArray(value.context) ? { context: value.context } : {}),
      ...(typeof value.plan === "string" ? { plan: value.plan } : {}),
      // Only a non-empty list is carried. The prepare pass hands back a card that
      // always has a verify array (an omitted one reads as []), so an empty one
      // here means "not said", and a prepare pass must not wipe checks a person set.
      ...(Array.isArray(value.verify) && value.verify.length > 0
        ? { verify: normaliseVerify(value.verify) }
        : {}),
    };
  }

  /**
   * A quick ticket may be confirmed with gaps. Nothing runs until a planner
   * pass fills them; a failed pass leaves the ticket in Todo with the reason on
   * it, so the next allocation pass can try again instead of losing the card.
   */
  /**
   * A card the planner split out of a parked quick ticket becomes its own quick
   * ticket in Todo. It carries the person's original request, so each card still
   * reads as the ask it came from.
   */
  function splitTicket(source: Ticket, card: DraftCard): Ticket {
    const intent = (source.context ?? []).find((line) => line.startsWith("Original user intent: "));
    const context = [...(card.context ?? [])];
    const requested = intent ?? (source.goal ? `Original user intent: ${source.goal}` : null);
    if (requested && !context.includes(requested)) context.push(requested);
    return db.createTicket({
      title: card.title.trim() || source.title,
      goal: card.goal,
      out_of_scope: card.out_of_scope,
      acceptance: card.acceptance,
      likely_files: [...card.likely_files],
      context,
      verify: normaliseVerify(card.verify),
      state: "todo",
      quick: true,
      planner_harness: source.planner_harness,
      repo: source.repo,
    });
  }

  async function runPrepare(ticket: Ticket): Promise<Ticket> {
    const missing = checkSpec(ticket).missing;
    const planned: DraftCard[] = [];
    try {
      const filled = prepareOverride
        ? await prepareOverride(ticket, missing)
        : await (async () => {
            const index = await ensureIndex(false);
            const requested = missing.length
              ? missing.join(", ")
              : "anything the prepare pass finds uncheckable";
            const choice = plannerChoice(ticket.planner_harness?.trim() || undefined);
            if (
              choice.model &&
              !modelFitsHarness(choice.command, choice.model, await harnessModels(choice.command))
            ) {
              throw new Error(
                `Planner model "${choice.model}" isn't available on ${choice.command}. Pick another planner model in New task.`,
              );
            }
            const prepared = await runPlan(
              [
                {
                  role: "user",
                  content:
                    `(prepare) The ticket below was captured with Quick and is parked in Todo ` +
                    `until its spec is complete. Fill ${requested}. Preserve the person's ` +
                    `intent and any existing exclusions or checks. Rewrite the goal as ` +
                    `Today: <current state>. After: <desired change>. Done when: <observable ` +
                    `result>. Use the original request in ticket context when present, otherwise ` +
                    `use the existing goal. Do not invent current state or outcomes. Also add ` +
                    `only what is missing: a real ` +
                    `exclusion in out_of_scope, checkable acceptance (including a failure case), ` +
                    `and likely files read from the repo. Return the complete card, same id.\n\n` +
                    `${ticket.title}\n${ticket.goal}\n${ticket.out_of_scope}\n` +
                    `${ticket.acceptance}\n${ticket.likely_files.join(", ")}\n` +
                    `${(ticket.context ?? []).join("\n")}`,
                },
              ],
              index ? renderBrief(index) : "",
              { reply: "", questions: [], cards: [draftOf(ticket)] },
              db.listTickets().map((item) => ({
                id: item.id,
                title: item.title,
                state: item.state,
              })),
              undefined,
              null,
              "new-task",
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              choice.model,
              choice.command,
            );
            planned.push(...prepared.cards);
            return (
              prepared.cards.find((card) => card.id === ticket.id) ?? prepared.cards[0] ?? null
            );
          })();

      const next = db.updateSpec(ticket.id, fieldsOf(filled));
      if (!next) throw new Error(`no ticket ${ticket.id}`);
      const check = checkSpec(next);
      if (!check.ok) {
        throw new Error(`spec is still incomplete: ${check.missing.join(", ")}`);
      }
      // Only after the original is complete: a failed pass creates nothing, so
      // the retry on the next allocation pass cannot duplicate these cards.
      const extra = planned.filter((card) => card !== filled);
      // The split cards name each other by card id; the tickets do it by ticket id.
      const ids = new Map<string, string>();
      for (const card of planned) {
        ids.set(card.id, card === filled ? ticket.id : splitTicket(ticket, card).id);
      }
      for (const card of planned) {
        const waits = (card.depends_on ?? []).flatMap((id) => ids.get(id) ?? []);
        const target = ids.get(card.id)!;
        if (waits.length === 0) continue;
        db.setDependencies(target, [...(db.getTicket(target)?.depends_on ?? []), ...waits]);
      }
      if (extra.length > 0) void scheduleTickets();
      return db.getTicket(ticket.id) ?? next;
    } catch (cause) {
      db.setPrepareError(ticket.id, describeError(cause));
      return db.getTicket(ticket.id) ?? ticket;
    }
  }

  async function fillSlots(): Promise<void> {
    // A parked quick ticket is not queued until its spec is checkable. This is
    // also the retry: every allocation pass gives a failed prepare another go.
    for (const ticket of db.listTickets()) {
      if (ticket.state !== "todo" || !ticket.quick) continue;
      let current = ticket;
      if (!checkSpec(current).ok) {
        // oxlint-disable-next-line no-await-in-loop
        current = await runPrepare(current);
      }
      if (current.state !== "todo" || !checkSpec(current).ok) continue;
      // A card with dependencies is queued by the release below, not here.
      if (current.depends_on?.length) continue;
      try {
        // oxlint-disable-next-line no-await-in-loop
        db.transition(current.id, "queued", { profile: current.profile ?? "developer" });
      } catch {
        // A card the person moved in the meantime is not this pass's business.
      }
    }

    noteStuckDependencies();
    await releaseWaiting();

    const queued = db.listTickets().filter((ticket) => ticket.state === "queued");
    for (const ticket of queued) {
      if (runs.runningCount() >= maxConcurrentRuns()) return;
      if (runs.isRunning(ticket.id)) continue;
      try {
        // Slots are filled in board order; parallel checkout creation would make
        // the order depend on git timing instead.
        // oxlint-disable-next-line no-await-in-loop
        const worktree = await checkoutFor(ticket);
        // Git may have taken a while; the person could have moved it since.
        const current = db.getTicket(ticket.id);
        if (!current || current.state !== "queued") continue;
        const started = db.transition(ticket.id, "in_progress");
        // oxlint-disable-next-line no-await-in-loop
        await runs.begin(started, worktree);
      } catch {
        // A ticket that cannot get a worktree stays queued rather than wearing
        // a false in_progress badge. Try the next one, if there is one.
      }
    }
  }

  /**
   * The PR's URL, as the ticket stores it. An agent that opened the PR outside
   * the ticket worktree reports it in a done comment, so a board written before
   * `pr_url` existed still has a readable answer in its timeline.
   */
  function latestPullRequestUrl(ticketId: string): string | null {
    const stored = db.getTicket(ticketId)?.pr_url;
    if (stored) return stored;
    for (const comment of db.listComments(ticketId).toReversed()) {
      if (comment.type !== "system" && comment.type !== "done") continue;
      const url = pullRequestUrlIn(comment.text);
      if (url) return url;
    }
    return null;
  }

  /**
   * A PR URL is a fact whether the manager observed it or a person typed it.
   * Recording it on the ticket is what the drawer and the reviewer read.
   */
  function notePullRequest(ticketId: string, text: string): void {
    const url = pullRequestUrlIn(text);
    if (url) db.setPullRequest(ticketId, url);
  }

  /**
   * A person mentioning an agent is a request for a second pass in the same
   * worktree. A reviewer stays in Review and only writes a comment; a developer
   * or tester is a send-back, so the card moves to In Progress while it works.
   */
  async function startMentionRun(ticket: Ticket, comment: Comment): Promise<void> {
    const [name] = mentionedProfiles(comment.text);
    if (!name) return;
    const profile = profileFor(name);
    const note = (text: string) =>
      db.addComment({ ticket_id: ticket.id, type: "system", author: "zelio", text });

    if (!hasMentionInstruction(comment.text)) {
      note(
        `@${name} was mentioned, but there is no question or instruction to act on. Add one to start a run.`,
      );
      return;
    }

    if (runs.isRunning(ticket.id)) {
      const delivered = await runs.sendMessage(
        ticket.id,
        profile.name,
        `${comment.text}\n\nReply in the shared thread using zelio ticket comment "$ZELIO_TICKET_ID" --type comment --reply-to "${comment.id}" --text "...". This is an intermediate update; keep working and do not change ticket status just because you replied.`,
        comment.id,
      );
      if (delivered) {
        note(
          `Mention delivered to @${name}; awaiting response. The agent continues its current task.`,
        );
      } else {
        note(
          `@${name} cannot receive messages during this run. Your comment is saved; mention @${name} again after the current run finishes.`,
        );
      }
      return;
    }
    if (runs.runningCount() >= maxConcurrentRuns()) {
      note(`All agent slots are busy; @${name} has not started yet.`);
      return;
    }
    if (profile.name === "reviewer" && ticket.state !== "review") {
      note(`@${name} reviews only tickets in Review; this ticket is ${ticket.state}.`);
      return;
    }
    if (ticket.state !== "review" && ticket.state !== "blocked" && ticket.state !== "in_progress") {
      note(
        `Mention runs start from Review, Blocked, or In Progress; this ticket is ${ticket.state}. The comment is saved for its next run.`,
      );
      return;
    }

    let worktree: Worktree;
    try {
      worktree = await checkoutFor(ticket);
    } catch (cause) {
      note(
        `@${name} could not start: ${
          cause instanceof Error ? cause.message : "the worktree could not be prepared"
        }`,
      );
      return;
    }

    const reviewer = profile.name === "reviewer";
    // The reviewer runs on the planner's setup, like the automatic review.
    const reviewerSetup = reviewer ? plannerSetup() : null;
    const job: RunJob = {
      prompt: reviewer
        ? buildReviewPrompt(
            ticket,
            comment,
            latestPullRequestUrl(ticket.id),
            absoluteAttachments(root, ticket.attachments),
          )
        : buildCommentPrompt(ticket, comment, absoluteAttachments(root, ticket.attachments)),
      profile: profile.name,
      ...(reviewerSetup ? { ...reviewerSetup, model: reviewerSetup.model ?? "" } : {}),
      // A verified ticket's developer never commits or reports Review: the board
      // checks and publishes, so its comment runs get the verified doctrine.
      systemPrompt: reviewer
        ? REVIEW_AGENT_PROMPT
        : (ticket.verify ?? []).length > 0
          ? VERIFIED_CODING_AGENT_PROMPT
          : COMMENT_AGENT_PROMPT,
      // The reviewer reads the Review column's standing instructions; a comment
      // run by the developer stays on In Progress, where the ticket is worked.
      ...(reviewer ? { stage: "review" as const } : {}),
      label: reviewer ? "Reviewing the diff" : "Working on your comment",
      retry: !reviewer,
      source: "comment",
      sourceCommentId: comment.id,
      // A send-back asks for a change; the reviewer only reads.
      expectsChange: !reviewer,
    };

    let status: RunStatus;
    try {
      status = await runs.begin(ticket, worktree, 1, job);
    } catch (cause) {
      note(
        `@${name} could not start: ${cause instanceof Error ? cause.message : "the run was refused"}`,
      );
      return;
    }
    if (status.phase !== "running") {
      note(`@${name} could not start: ${status.error ?? "the run failed"}`);
      return;
    }

    // A review comment is a read: the card stays in Review while the reviewer
    // looks. A developer mention is a send-back, so the card becomes truthful
    // as soon as the run exists.
    if (!reviewer && ticket.state !== "in_progress") {
      try {
        db.transition(ticket.id, "in_progress");
      } catch (cause) {
        runs.cancel(ticket.id);
        note(
          `@${name} started but the ticket could not move: ${
            cause instanceof Error ? cause.message : "the transition was refused"
          }`,
        );
      }
    }
  }

  /**
   * One allocator, so two confirms arriving together cannot both see a free
   * slot and start three agents. A request that lands mid-pass asks for one
   * more pass instead of running beside it.
   */
  function scheduleTickets(): Promise<void> {
    if (scheduling) {
      scheduleRequested = true;
      return scheduling;
    }
    scheduling = (async () => {
      do {
        scheduleRequested = false;
        // oxlint-disable-next-line no-await-in-loop
        await fillSlots();
      } while (scheduleRequested);
    })().finally(() => {
      scheduling = null;
    });
    return scheduling;
  }

  /**
   * What a card's developer run is: the developer profile's harness, the models
   * that harness lists, and its own model and effort. Listing spawns the
   * harness, so a list is kept for a few minutes per harness; a list that
   * failed is kept too, as empty, so a broken harness is not asked every turn.
   */
  const discover =
    listModels ?? ((value: string) => listHarnessModels(value, { listCodex: listCodexModels }));
  const listedModels = new Map<string, { at: number; models: Promise<string[]> }>();
  const hiddenModels = (command: string, models: string[]) =>
    models.filter(
      (model) => !(db.getBoardSettings().hiddenModels?.[command] ?? []).includes(model),
    );
  const harnessModels = (command: string): Promise<string[]> => {
    const cached = listedModels.get(command);
    if (cached && Date.now() - cached.at < MODEL_LIST_TTL_MS) return cached.models;
    const models = discover(command)
      .then((result) => result.models)
      .catch(() => []);
    listedModels.set(command, { at: Date.now(), models });
    return models;
  };
  const developerBrief = async (plannerHarness?: string): Promise<DeveloperBrief> => {
    const profile = db.getProfile("developer") ?? profileFor("developer");
    const command =
      plannerChoiceForRun() && plannerHarness
        ? plannerHarness
        : profile.harness.trim() || effectiveHarness();
    const profileHarness = profile.harness.trim() || effectiveHarness();
    return {
      harness: command,
      models: hiddenModels(command, await harnessModels(command)),
      model: command === profileHarness ? profile.model.trim() : "",
      thinking: profile.thinking,
      skills: skillBriefs(readSkills(skills)),
    };
  };

  /**
   * The harness and model one planner turn runs on: the dialog's pick for the
   * turn, else the board's harness and its saved model.
   */
  const plannerChoice = (turnHarness?: string, turnModel?: string) => {
    const command = turnHarness || boardPlannerHarness();
    return {
      command,
      model: turnModel === undefined ? plannerModelFor(command) : turnModel.trim(),
    };
  };

  const runPlan =
    plan ??
    (async (
      messages: ChatMessage[],
      brief: string,
      draft: Plan | null,
      board: BoardTicket[],
      onStatus?: (status: TurnStatus) => void,
      handoff?: Handoff | null,
      mode?: PlanMode,
      onStats?: (stats: TurnStats) => void,
      attachments: string[] = [],
      images: AttachmentImage[] = [],
      thinking?: ThinkingLevel,
      findings?: ResearchFinding[],
      timeoutMs?: number,
      linked?: LinkedBoardBrief[],
      turnModel?: string,
      turnHarness?: string,
      onText?: (delta: string) => void,
      /** A thread dedicated to an attached repo runs there, not in the home folder. */
      threadRoot?: string,
    ) => {
      const choice = plannerChoice(turnHarness, turnModel);
      return runOrchestrator({
        repoRoot: threadRoot ?? root,
        messages,
        brief,
        plan: draft,
        board,
        handoff,
        // The door changes the directive. Dropping it here silently gave every
        // real turn the chat prompt while tests saw the new-task one.
        mode,
        attachments,
        images,
        command: choice.command,
        // The dialog's choices for this turn, else the saved planner model for that harness.
        planner: createPlanner(choice.command, choice.model),
        model: choice.model || undefined,
        thinking: thinking ?? plannerThinkingForTurn(),
        budget: plannerToolBudget,
        // The planner and the run it writes for must agree on what "done" means;
        // otherwise every ticket it drafts asks for a check the run will skip.
        workflow: db.getStageWorkflow("in_progress"),
        onStatus,
        onStats,
        onText,
        research: findings,
        timeoutMs,
        linkedBoards: linked,
        // The intake drafts no run, so it does not wait on a model list.
        developer:
          mode === "intake"
            ? null
            : await developerBrief(plannerChoice(turnHarness, turnModel).command),
      });
    });

  // A test that injected the planner explicitly asked for no subprocess. Only
  // an explicitly named harness (or a summary injection) opts back in.
  const harnessNamed = harness !== undefined || process.env.ZELIO_HARNESS !== undefined;
  const runSummary =
    summarize ??
    (plan && !harnessNamed
      ? async () => {
          throw new OrchestratorError("harness", "no summary harness in this test");
        }
      : (request: SummaryRequest) =>
          summarizeConversation({
            repoRoot: root,
            messages: request.messages,
            plan: request.plan,
            board: request.board,
            priorSummary: request.priorSummary,
            command: boardPlannerHarness(),
            planner: createPlanner(boardPlannerHarness(), effectivePlannerModel()),
            model: effectivePlannerModel() || undefined,
            timeoutMs: summaryTimeoutMs,
            thinking: plannerThinkingForTurn(),
            onStatus: request.onStatus,
          }));

  /**
   * The repo map, cached against `git HEAD`. Built once at startup, rebuilt
   * when the commit changes, and never allowed to fail a plan: a stale map is
   * better than a refused message.
   */
  let indexing: Promise<RepoIndex | null> | null = null;

  /**
   * `onBuild` fires only when the map is really being built — not when the
   * cached one is current — so a caller can say so without guessing. It also
   * fires when this call joins a build already in flight, because from the
   * person's side the wait is the same one.
   */
  function ensureIndex(force = false, onBuild?: () => void): Promise<RepoIndex | null> {
    if (indexing) {
      onBuild?.();
      return indexing;
    }

    indexing = (async () => {
      try {
        if (indexOverride) {
          onBuild?.();
          const built = await indexOverride();
          db.saveRepoIndex(built);
          return built;
        }

        const stored = db.getRepoIndex();
        const head = await readHead(root);
        if (!force && stored && stored.head === head) return stored;

        onBuild?.();
        const built = await buildIndex(root);
        db.saveRepoIndex(built);
        return built;
      } catch {
        return db.getRepoIndex();
      } finally {
        indexing = null;
      }
    })();

    return indexing;
  }

  if (indexOnStart) void ensureIndex();

  // The name is separate from the index: the pill can say which repo it is
  // before (or without) a map being built. Asked once, then remembered.
  let repoName: Promise<string> | null = null;
  const ensureRepoName = () => (repoName ??= readRepoName(root));

  const repoStatus = async () => {
    const stored = db.getRepoIndex();
    return {
      name: stored?.name ?? (await ensureRepoName()),
      indexing: indexing !== null,
      index: stored
        ? {
            head: stored.head,
            indexed_at: stored.indexed_at,
            file_count: stored.file_count,
            duration_ms: stored.duration_ms,
          }
        : null,
    };
  };

  app.onError((error, c) => {
    if (error instanceof AttachmentError) return c.json({ error: error.message }, 400);
    if (error instanceof TransitionError) {
      return c.json({ error: error.message, from: error.from, to: error.to }, 409);
    }
    if (error instanceof OrchestratorError) {
      const status = error.kind === "timeout" ? 504 : 502;
      return c.json({ error: error.message, kind: error.kind }, status);
    }
    if (error instanceof WorktreeError) {
      return c.json({ error: error.message, kind: error.kind }, 409);
    }
    if (error instanceof RunAlreadyActiveError) {
      return c.json({ error: error.message }, 409);
    }
    if (error instanceof VoiceError) {
      const status = error.kind === "unavailable" ? 503 : error.kind === "timeout" ? 504 : 502;
      return c.json({ error: error.message, kind: error.kind }, status);
    }
    return c.json({ error: error.message }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true, columns: BOARD_COLUMNS }));

  /**
   * Board-scoped settings. They are read by the server on every allocation and
   * planner turn, so a save takes effect without a restart.
   */
  const effectiveBoardSettings = (): BoardSettings => {
    const settings = db.getBoardSettings();
    const forcedOff = testsFirstForcedOff();
    return {
      ...settings,
      testsFirstEnabled: forcedOff ? false : settings.testsFirstEnabled,
      testsFirstForcedOff: forcedOff,
    };
  };
  app.get("/api/settings", auth, (c) => c.json({ settings: effectiveBoardSettings() }));

  // The machine setup carries the harness only. Models come from the board
  // settings, the Agents page, or the harness's own default.
  app.get("/api/setup", auth, (c) => {
    const saved = setupStore.read();
    return c.json({
      setup: {
        harness: saved.harness,
        completedAt: saved.completedAt,
        effectiveHarness: effectiveHarness(),
      },
    });
  });

  const providerSignIns = new ProviderSignIns(providerAuth?.signIn);
  const keyDeps = providerAuth?.keys ?? {};

  app.get("/api/providers", auth, async (c) => {
    const detected = await detectHarnesses();
    const installed = Object.fromEntries(detected.map((item) => [item.id, item.installed]));
    const [
      claude,
      openai,
      piOpenAISubscription,
      piOpenAIKey,
      deepseek,
      googleSubscription,
      googleApiKey,
      opencode,
    ] = await Promise.all([
      checkHarnessAuth("claude"),
      checkHarnessAuth("codex"),
      checkPiModelAuth("openai-codex/gpt-5"),
      checkPiModelAuth("openai/gpt-5"),
      checkPiModelAuth("deepseek/deepseek-chat"),
      checkPiModelAuth("google-gemini-cli/gemini-2.5-pro"),
      checkPiModelAuth("google/gemini-2.5-pro"),
      checkHarnessAuth("opencode"),
    ]);
    return c.json({
      providers: {
        installed,
        signIns: providerSignIns.snapshot(),
        claude,
        openai,
        piOpenAISubscription,
        piOpenAIKey,
        deepseek,
        googleSubscription,
        googleApiKey,
        opencode,
      },
    });
  });

  app.post("/api/providers/pi/install", auth, async (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "Pi can only be installed from the local board" }, 403);
    }
    try {
      await installHarness("pi");
      return c.json({ installed: true });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Pi installation failed";
      return c.json({ error: message }, 500);
    }
  });

  app.put("/api/settings", auth, async (c) => {
    const body = await c.req
      .json<{
        maxAgents?: unknown;
        plannerThinking?: unknown;
        testsFirstEnabled?: unknown;
        plannerChoiceEnabled?: unknown;
        plannerHarness?: unknown;
        plannerModel?: unknown;
        hiddenModels?: unknown;
      }>()
      .catch(
        () =>
          ({}) as {
            maxAgents?: unknown;
            plannerThinking?: unknown;
            testsFirstEnabled?: unknown;
            plannerChoiceEnabled?: unknown;
            plannerHarness?: unknown;
            plannerModel?: unknown;
            hiddenModels?: unknown;
          },
      );

    const patch: Partial<BoardSettings> = {};
    if (body.maxAgents !== undefined) {
      const maxAgents = asMaxAgents(body.maxAgents);
      if (maxAgents === null) return c.json({ error: "maxAgents must be 2 through 6" }, 400);
      patch.maxAgents = maxAgents;
    }
    if (body.plannerThinking !== undefined) {
      const chosen = asPlannerThinking(body.plannerThinking);
      if (!chosen) return c.json({ error: "unknown thinking level" }, 400);
      patch.plannerThinking = chosen;
    }
    if (body.testsFirstEnabled !== undefined) {
      if (typeof body.testsFirstEnabled !== "boolean")
        return c.json({ error: "testsFirstEnabled must be a boolean" }, 400);
      patch.testsFirstEnabled = body.testsFirstEnabled;
    }
    if (body.plannerChoiceEnabled !== undefined) {
      if (typeof body.plannerChoiceEnabled !== "boolean")
        return c.json({ error: "plannerChoiceEnabled must be a boolean" }, 400);
      patch.plannerChoiceEnabled = body.plannerChoiceEnabled;
    }
    if (body.plannerHarness !== undefined) {
      if (typeof body.plannerHarness !== "string")
        return c.json({ error: "plannerHarness must be a string" }, 400);
      const invalidHarness = unknownHarness(body.plannerHarness);
      if (invalidHarness) return c.json({ error: `unknown harness: ${invalidHarness}` }, 400);
      patch.plannerHarness = body.plannerHarness.trim();
    }
    if (body.hiddenModels !== undefined) {
      if (
        !body.hiddenModels ||
        typeof body.hiddenModels !== "object" ||
        Array.isArray(body.hiddenModels) ||
        Object.values(body.hiddenModels).some(
          (models) => !Array.isArray(models) || models.some((model) => typeof model !== "string"),
        )
      )
        return c.json({ error: "hiddenModels must map harnesses to model lists" }, 400);
      patch.hiddenModels = body.hiddenModels as Record<string, string[]>;
    }
    if (body.plannerModel !== undefined) {
      if (typeof body.plannerModel !== "string" || body.plannerModel.trim().length > 200)
        return c.json({ error: "plannerModel must be a string up to 200 characters" }, 400);
      patch.plannerModel = body.plannerModel.trim();
    }
    if (Object.keys(patch).length === 0) return c.json({ error: "nothing to save" }, 400);

    db.setBoardSettings(patch);
    const settings = effectiveBoardSettings();
    // Raising the cap should start queued work now, not at the next unrelated
    // event. Lowering it never kills a run; it only stops new ones.
    if (patch.maxAgents !== undefined) void scheduleTickets();
    return c.json({ settings });
  });

  /**
   * The agent's own door to the board. It is authenticated by a per-run ticket
   * token, not the server token, so a process can move only its own ticket and
   * only to a state it is allowed to claim. Status is never inferred from
   * stdout; this request is the status.
   */
  app.post("/api/tickets/:id/report", async (c) => {
    const id = c.req.param("id");
    if (!runs.verifyStatusToken(id, c.req.header("x-zelio-ticket-token") ?? "")) {
      return c.json({ error: "invalid ticket token" }, 401);
    }
    const parsed = normaliseRunResult(await c.req.json().catch(() => null));
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const result = await runs.reportResult(id, parsed.report);
    if (!result.ok) return c.json({ error: result.error }, 409);
    notePullRequest(id, parsed.report.summary);
    // The lead now reads the blocker; the run ends with the report as its outcome.
    if (result.escalated)
      return c.json({ accepted: true, state: "blocked", escalated: true, ticket: result.ticket });
    return c.json({ accepted: true, state: result.ticket.state, ticket: result.ticket });
  });

  app.post("/api/tickets/:id/status", async (c) => {
    const id = c.req.param("id");
    const ticketToken = c.req.header("x-zelio-ticket-token") ?? "";
    if (!agentTokenOk(id, ticketToken)) {
      return c.json({ error: "invalid ticket token" }, 401);
    }

    const body = await c.req
      .json<{ to?: unknown; reason?: unknown; unblock?: unknown }>()
      .catch(() => ({}) as { to?: unknown; reason?: unknown; unblock?: unknown });
    const to = body.to;
    if (to !== "review" && to !== "blocked") {
      return c.json(
        {
          error:
            "status must be review or blocked. Starting a run already establishes In Progress; no progress/keepalive update is needed. Use report_result to report completion or a genuine blocker. Done belongs to human review.",
          code: "invalid_status_target",
          allowed: ["review", "blocked"],
          current_state: db.getTicket(id)?.state ?? null,
        },
        400,
      );
    }

    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const unblock = typeof body.unblock === "string" ? body.unblock.trim() : "";
    if (to === "blocked" && !reason) {
      return c.json({ error: "a blocked ticket needs a reason" }, 400);
    }

    const ticket = db.getTicket(id);
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    if (ticket.state !== "in_progress" && ticket.state !== "handed_off") {
      return c.json({ error: `ticket is ${ticket.state}` }, 409);
    }

    // A handed-off ticket has no board run to observe commands in, and the
    // person drove the agent that did the work, so the review they are about
    // to do is the gate. The board still wants the done report on the card.
    if (ticket.state === "handed_off") {
      if (to === "review") {
        const since = Date.parse(ticket.handoff?.at ?? "") || 0;
        const reported = db
          .listComments(id)
          .some((comment) => comment.type === "done" && Date.parse(comment.created_at) >= since);
        if (!reported) {
          return c.json(
            { error: "post a done comment with what changed and how you verified it first" },
            409,
          );
        }
      }
      const next = db.transition(id, to, {
        blocker_kind: to === "blocked" ? "decision" : null,
        blocker_reason: to === "blocked" ? reason : null,
        blocker_unblock: to === "blocked" && unblock ? unblock : null,
      });
      return c.json({ ticket: next });
    }

    if (to === "review" && (ticket.verify ?? []).length > 0) {
      return c.json(
        {
          error:
            "This ticket is verified by the board. End your turn instead: the board runs its checks and, if they pass, commits, pushes, opens the pull request and moves the ticket to Review.",
          code: "verified_by_board",
        },
        409,
      );
    }

    if (to === "review") {
      const startedAt = runs.runStartedAt(id) ?? Date.now();
      const runComments = db
        .listComments(id)
        .filter((comment) => Date.parse(comment.created_at) >= startedAt);
      const evidence = reviewEvidence(runComments, runs.reviewVerification(id));
      if (!evidence.ok) {
        return c.json({ error: evidence.note ?? "review needs evidence" }, 409);
      }
    }

    const next = db.transition(id, to, {
      blocker_kind: to === "blocked" ? "decision" : null,
      blocker_reason: to === "blocked" ? reason : null,
      blocker_unblock: to === "blocked" && unblock ? unblock : null,
    });
    // The agent has said what happened, so the process can stop. The ticket is
    // already in its new state; this is not a user cancellation.
    runs.settle(id);
    return c.json({ ticket: next });
  });

  /**
   * Explicit verification for the active run. A command passing is distinct
   * from the agent confirming that required behavioral acceptance was checked.
   * This records evidence only; status still moves through the status endpoint.
   */
  app.post("/api/tickets/:id/verification", async (c) => {
    const id = c.req.param("id");
    const ticketToken = c.req.header("x-zelio-ticket-token") ?? "";
    if (!runs.verifyStatusToken(id, ticketToken)) {
      return c.json({ error: "invalid ticket token" }, 401);
    }
    const body = await c.req
      .json<{ command?: unknown; outcome?: unknown; acceptance?: unknown }>()
      .catch(() => ({}) as { command?: unknown; outcome?: unknown; acceptance?: unknown });
    const command = typeof body.command === "string" ? body.command.trim() : "";
    const outcomes = ["passed", "failed", "skipped", "not_run"];
    const acceptance = ["verified", "unverified"];
    if (!command) return c.json({ error: "command is required" }, 400);
    if (!outcomes.includes(String(body.outcome))) {
      return c.json({ error: "outcome must be passed, failed, skipped or not_run" }, 400);
    }
    if (!acceptance.includes(String(body.acceptance))) {
      return c.json({ error: "acceptance must be verified or unverified" }, 400);
    }
    const recorded = runs.recordVerification(id, {
      command,
      outcome: body.outcome as "passed" | "failed" | "skipped" | "not_run",
      acceptance: body.acceptance as "verified" | "unverified",
    });
    if (!recorded) {
      return c.json(
        {
          error:
            "no completed successful command matching this verification was observed in the current run",
        },
        409,
      );
    }
    return c.json({ recorded: true });
  });

  /**
   * Typed events from the agent working the ticket. Same per-run token as the
   * status endpoint, so a process can only write to its own card.
   */
  app.post("/api/tickets/:id/agent-comments", async (c) => {
    const id = c.req.param("id");
    const ticketToken = c.req.header("x-zelio-ticket-token") ?? "";
    if (!agentTokenOk(id, ticketToken)) {
      return c.json({ error: "invalid ticket token" }, 401);
    }

    const body = await c.req
      .json<{ type?: unknown; text?: unknown; blocker_kind?: unknown; reply_to?: unknown }>()
      .catch(
        () =>
          ({}) as { type?: unknown; text?: unknown; blocker_kind?: unknown; reply_to?: unknown },
      );
    const type = body.type;
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (
      type !== "comment" &&
      type !== "decision" &&
      type !== "blocker" &&
      type !== "done" &&
      type !== "review"
    ) {
      return c.json({ error: "type must be comment, decision, blocker, done or review" }, 400);
    }
    const replyTo = typeof body.reply_to === "string" ? body.reply_to : null;
    if (replyTo && !db.listComments(id).some((candidate) => candidate.id === replyTo)) {
      return c.json({ error: "reply_to must identify a comment on this ticket" }, 400);
    }
    if (!text) return c.json({ error: "text is required" }, 400);

    const blockerKind = body.blocker_kind === "needs_human" ? "needs_human" : ("decision" as const);
    if (type !== "blocker" && body.blocker_kind !== undefined) {
      return c.json({ error: "only a blocker comment carries a kind" }, 400);
    }

    const ticket = db.getTicket(id);
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    const identity =
      ticket.state === "handed_off"
        ? { profile: ticket.handoff?.harness ?? "agent", runId: null }
        : runs.activeIdentity(id);
    if (!identity) return c.json({ error: "the run has finished" }, 409);

    const comment = db.addComment({
      ticket_id: id,
      type,
      text,
      author: identity.profile,
      blocker_kind: type === "blocker" ? blockerKind : null,
      reply_to: replyTo,
      run_id: identity.runId,
    });
    notePullRequest(id, text);
    return c.json({ comment }, 201);
  });

  app.use("/api/*", auth, idempotency);

  /**
   * Sign-in and key saves change this machine's credentials, so both are local
   * only. They sit below the auth registration on purpose: Hono runs handlers in
   * registration order, so a route above it would never see the principal.
   */
  app.post("/api/providers/:provider/sign-in", async (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "Sign-in is available from the local board only" }, 403);
    }
    const provider = c.req.param("provider");
    if (!isSignInId(provider)) return c.json({ error: "This provider has no sign-in" }, 404);
    try {
      return c.json({ signIn: await providerSignIns.start(provider) });
    } catch (cause) {
      if (cause instanceof SignInBusyError) {
        return c.json({ error: cause.message, code: "busy" }, 409);
      }
      throw cause;
    }
  });

  app.post("/api/providers/:provider/key", async (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "API keys are saved from the local board only" }, 403);
    }
    const provider = c.req.param("provider");
    if (!isKeyId(provider)) return c.json({ error: "This provider does not take a key" }, 404);
    const body = await c.req.json<{ key?: unknown }>().catch(() => ({}) as { key?: unknown });
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!key) return c.json({ error: "Enter an API key" }, 400);
    if (key.length > 500 || /\s/.test(key)) {
      return c.json({ error: "That does not look like an API key. Paste the whole key." }, 400);
    }
    try {
      await saveProviderKey(provider, key, keyDeps);
      return c.json({ saved: true });
    } catch (cause) {
      if (cause instanceof ProviderKeyError) return c.json({ error: cause.message }, cause.status);
      return c.json({ error: "Could not save the key" }, 500);
    }
  });

  /**
   * Who the caller is and what it may do. The phone uses this to hide controls
   * the tunnel allowlist would refuse anyway; the server stays the authority.
   */
  app.get("/api/me", (c) => {
    const principal = c.get("principal");
    return c.json({
      principal:
        principal.kind === "tunnel"
          ? { kind: "tunnel", boardId: principal.boardId }
          : { kind: "local" },
      capabilities: capabilitiesFor(principal),
      build,
    });
  });

  /**
   * Who is signed in with Zelio Cloud: name, email and picture. The account is
   * the Mac's, so the tunnel allowlist does not carry this route and a phone
   * is refused here too. `no-store`: a new login must show on the next read.
   */
  app.get("/api/account", async (c) => {
    if (c.get("principal").kind !== "local") return c.json({ error: "Not available" }, 403);
    const current = account ? await account().catch(() => null) : null;
    return c.json({ account: current }, 200, { "Cache-Control": "no-store" });
  });

  /** Version skew: the phone compares this with the build in the tunnel hello. */
  app.get("/api/version", (c) =>
    c.json({ version: "1", protocol: 1, build, cliVersion }, 200, {
      "Cache-Control": "no-store",
    }),
  );

  /**
   * The whole board in one read. `rev` is the persisted board revision; the
   * ETag adds the in-memory live counter so a turn or run status change also
   * invalidates a cached snapshot. A matching If-None-Match is a 304 with no
   * ticket content, which is what makes the tick-then-refetch path cheap.
   */
  app.get("/api/snapshot", (c) => {
    const rev = db.revision();
    const etag = `"${rev}-${liveRev}"`;
    if (c.req.header("if-none-match") === etag) {
      return c.body(null, 304, { ETag: etag, "Cache-Control": "no-store" });
    }
    const commentCounts = db.ticketCommentCounts();
    return c.json(
      {
        rev,
        tickets: db.listTickets().map((ticket) => ({
          ...ticket,
          comment_count: commentCounts[ticket.id] ?? 0,
          ...(ticket.state === "review" && ticket.pr_url
            ? { mergeability: mergeWatcher.getMergeability(ticket.id) }
            : {}),
        })),
        // Off the board, but still readable: ⌘K searches these and opens one
        // in the same read-only drawer.
        archived: db.listArchivedTickets(),
        runs: db.latestAgentRuns(),
        // The card chip shows a ticket's whole spend, not only its latest run's.
        costs: db.ticketCostTotals(),
        turnStatus,
        runStatuses: runs.listStatuses(),
        serverTime: new Date().toISOString(),
      },
      200,
      { ETag: etag, "Cache-Control": "no-store" },
    );
  });

  /**
   * The phone's read-only surface. Deliberately narrower than `/api/tickets`:
   * the board list and one ticket's comments, with no agent run record and no
   * diff. The Mac relay client only forwards these two paths.
   */
  app.get("/api/mobile/board", (c) => c.json({ tickets: db.listTickets() }));

  app.get("/api/mobile/tickets/:id", (c) => {
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    return c.json({ ticket, comments: db.listComments(ticket.id) });
  });

  /**
   * The board's Pair phone dialog. The tunnel is the only thing that can register
   * a one-time code with the DO, so this route asks it for a fresh link and
   * renders the QR. Nothing long-lived is minted here, and the code expires.
   */
  app.post("/api/cloud/pair", async (c) => {
    const link = phone?.pair() ?? null;
    if (!link) {
      const signedIn = account ? await account().catch(() => null) : null;
      if (!signedIn) {
        return c.json(
          {
            error: "Pairing a phone needs a Zelio Cloud account. Sign in to continue.",
            code: "signed_out",
          },
          409,
        );
      }
      return c.json(
        {
          error:
            "The phone tunnel is not connected yet. Keep zelio running, signed in, and try again.",
          code: "tunnel_offline",
        },
        409,
      );
    }

    const qr = await QRCode.toDataURL(link.url, { margin: 1, width: 320 });
    return c.json({ ...link, qr });
  });

  /**
   * The Pair phone dialog's Sign in button. Local only: the tunnel allowlist
   * does not carry it, and a phone is refused here too.
   */
  app.post("/api/cloud/login", async (c) => {
    if (c.get("principal").kind !== "local") return c.json({ error: "Not available" }, 403);
    if (!phone?.signIn) return c.json({ error: "Sign-in is not available on this board" }, 501);
    try {
      return c.json(await phone.signIn());
    } catch (cause) {
      return c.json(
        { error: cause instanceof Error ? cause.message : "Could not start the sign-in" },
        500,
      );
    }
  });

  app.get("/api/profiles", (c) => c.json({ profiles: db.listProfiles() }));

  /**
   * The editable half of a profile. Permissions (whether it touches the repo and
   * shares the writer cap) are deliberately not in this body: changing what an
   * agent may do is a code decision, not a form field.
   */
  app.put("/api/profiles/:name", async (c) => {
    const name = c.req.param("name");
    if (!db.getProfile(name)) return c.json({ error: "no such profile" }, 404);

    const body = await c.req
      .json<Record<string, unknown>>()
      .catch(() => ({}) as Record<string, unknown>);
    const patch: ProfilePatch = {};
    for (const field of ["model", "harness", "extraPrompt"] as const) {
      if (body[field] === undefined) continue;
      if (typeof body[field] !== "string") {
        return c.json({ error: `${field} must be a string` }, 400);
      }
      patch[field] = body[field];
    }
    if (body.thinking !== undefined) {
      const level =
        typeof body.thinking === "string" ? parseThinkingLevel(body.thinking) : undefined;
      if (!level) {
        return c.json({ error: `thinking must be one of ${THINKING_LEVELS.join(", ")}` }, 400);
      }
      patch.thinking = level;
    }

    return c.json({ profile: db.updateProfile(name, patch) });
  });

  /** Back to the seed rows. The only way an edited profile forgets its edits. */
  app.post("/api/profiles/reset", (c) => c.json({ profiles: db.resetProfiles() }));

  /**
   * Skills a person keeps on the board. Like the profiles this is config: it
   * survives a board reset, and a skill keeps its enabled switch across restarts.
   */
  app.get("/api/skills", (c) => c.json({ skills: db.listSkills() }));

  app.post("/api/skills", async (c) => {
    const body = await c.req
      .json<Record<string, unknown>>()
      .catch(() => ({}) as Record<string, unknown>);
    const name = checkSkillName(body.name);
    if (!name.ok) return c.json({ error: name.error }, 400);
    const text = checkSkillText(body.text);
    if (!text.ok) return c.json({ error: text.error }, 400);
    if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled must be true or false" }, 400);
    }
    // A source is a label the page links to, so only a GitHub file link is kept.
    let source = "";
    if (body.source !== undefined && body.source !== "") {
      const link = githubSkillLink(body.source);
      if (!link.ok) return c.json({ error: link.error }, 400);
      source = link.value.source;
    }
    if (db.getSkill(name.value)) {
      return c.json({ error: `a skill named ${name.value} already exists` }, 409);
    }
    const skill = db.addSkill({
      name: name.value,
      text: text.value,
      source,
      enabled: body.enabled !== false,
    });
    return c.json({ skill }, 201);
  });

  /**
   * Reads a GitHub file and answers with what saving it would store. Nothing is
   * written here: the page shows the draft, and the person's confirm is the POST.
   */
  app.post("/api/skills/import", async (c) => {
    const body = await c.req.json<{ url?: unknown }>().catch(() => ({}) as { url?: unknown });
    const link = githubSkillLink(body.url);
    if (!link.ok) return c.json({ error: link.error }, 400);
    const loaded = await fetchSkillText(link.value.rawUrl);
    if (!loaded.ok) return c.json({ error: loaded.error }, loaded.status);
    return c.json({
      skill: { name: link.value.name, text: loaded.value.text, source: link.value.source },
    });
  });

  /** Edits the text, or flips the enabled switch. The name is the key and stays. */
  app.put("/api/skills/:name", async (c) => {
    const name = c.req.param("name");
    if (!db.getSkill(name)) return c.json({ error: "no such skill" }, 404);

    const body = await c.req
      .json<Record<string, unknown>>()
      .catch(() => ({}) as Record<string, unknown>);
    const patch: SkillPatch = {};
    if (body.text !== undefined) {
      const text = checkSkillText(body.text);
      if (!text.ok) return c.json({ error: text.error }, 400);
      patch.text = text.value;
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") {
        return c.json({ error: "enabled must be true or false" }, 400);
      }
      patch.enabled = body.enabled;
    }
    return c.json({ skill: db.updateSkill(name, patch) });
  });

  /**
   * What a harness says it can run. Discovery is a suggestion for the model
   * field, never a gate: a harness that is missing, slow or broken returns an
   * error payload and the page keeps its free-text field.
   */
  app.get("/api/agent-models", async (c) => {
    const command = asText(c.req.query("harness")) || effectiveHarness();
    const result = await discover(command);
    const includeHidden = c.req.query("includeHidden") === "true";
    return c.json({
      harness: command,
      models: includeHidden ? result.models : hiddenModels(command, result.models),
      hiddenModels: db.getBoardSettings().hiddenModels?.[command] ?? [],
      error: result.error,
      defaultModel: result.defaultModel ?? null,
    });
  });

  /**
   * Standing instructions per stage. This is config, not board state: the
   * person writes it once and every run started from that stage receives it.
   * It is read when a run starts and never copied onto the ticket.
   */
  app.get("/api/workflows", (c) => {
    const workflows = Object.fromEntries(
      (Object.keys(WORKFLOW_STAGES) as WorkflowStage[]).map((stage) => [
        stage,
        db.getStageWorkflow(stage),
      ]),
    );
    return c.json({ workflows });
  });

  app.put("/api/workflows/:stage", async (c) => {
    const stage = c.req.param("stage");
    if (!isWorkflowStage(stage)) return c.json({ error: `no such stage: ${stage}` }, 400);

    const body = await c.req
      .json<{ workflow?: unknown }>()
      .catch(() => ({}) as { workflow?: unknown });
    const parsed = normaliseWorkflow(body.workflow);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    return c.json({ workflow: db.setStageWorkflow(stage, parsed.workflow) });
  });

  /**
   * A person's comment. Mentions are resolved here, not in the browser, so a
   * comment is still a durable instruction even if the tab closes before the
   * agent starts.
   */
  app.post("/api/tickets/:id/comments", async (c) => {
    const id = c.req.param("id");
    const ticket = db.getTicket(id);
    if (!ticket) return c.json({ error: "no such ticket" }, 404);

    const body = await c.req.json<{ text?: unknown }>().catch(() => ({}) as { text?: unknown });
    const text = asText(body.text);
    if (!text) return c.json({ error: "text is required" }, 400);
    if (text.length > MAX_MESSAGE_CHARS) {
      return c.json({ error: `text is limited to ${MAX_MESSAGE_CHARS} characters` }, 400);
    }

    const comment = db.addComment({
      ticket_id: id,
      type: "comment",
      author: "user",
      text,
    });
    notePullRequest(id, text);
    await startMentionRun(ticket, comment);
    return c.json({ comment }, 201);
  });

  /**
   * What recent planner turns cost. This is a diagnostic surface, not a board
   * one: it reads the log and changes nothing. Percentiles, because the p90 is
   * the number a person actually feels — the average hides the turn that hit a
   * cold map after a week away.
   */
  app.get("/api/metrics", (c) => {
    const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? 200) || 200));
    const turns = db.listPlannerTurns(limit);
    const forDoor = (kind: string) => turns.filter((turn) => turn.kind === kind);
    return c.json({
      all: summariseTurns(turns),
      panel: summariseTurns(forDoor("panel")),
      task: summariseTurns(forDoor("task")),
      newTask: summariseTurns(newTaskTurns(turns)),
      // The two aggregates on Insights that are read from runs rather than
      // turns. Existing fields keep their shape; these are additions.
      tokens: db.tokenTotals(),
      cost: db.costTotal(),
      recent: turns.slice(0, 20),
    });
  });

  app.get("/api/tickets", (c) => c.json({ tickets: db.listTickets() }));

  /**
   * What each card's latest run did, in one read. The board renders every
   * column from this, so a card can say how long its last run took and what it
   * cost without anyone opening its timeline first.
   */
  app.get("/api/runs/latest", (c) =>
    c.json({ runs: db.latestAgentRuns(), costs: db.ticketCostTotals() }),
  );

  app.get("/api/tickets/:id", (c) => {
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    return c.json({
      ticket,
      comments: db.listComments(ticket.id),
      run: db.latestAgentRun(ticket.id),
    });
  });

  /**
   * The agent working a ticket: the board's run, or the terminal agent the
   * person took it into. Either token opens only that one ticket.
   */
  function agentTokenOk(ticketId: string, token: string): boolean {
    return runs.verifyStatusToken(ticketId, token) || db.verifyHandoffToken(ticketId, token);
  }

  /** Stop a live run and wait for its process before touching its worktree. */
  async function stopRun(ticketId: string, mode: "settle" | "cancel"): Promise<void> {
    if (!runs.isRunning(ticketId)) return;
    const settled = runs.whenSettled(ticketId);
    if (mode === "settle") runs.settle(ticketId);
    else runs.cancel(ticketId);
    await settled;
  }

  /**
   * A person's own way off the board. The card, its comments and its runs go
   * in one step, and the ticket's checkout and branch go with them: a row nobody
   * can open must not keep a claim on disk or on origin. A cancelled ticket is
   * the ending that keeps its checkout.
   */
  app.delete("/api/tickets/:id", async (c) => {
    const id = c.req.param("id");
    const ticket = db.getTicket(id);
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    await stopRun(id, "cancel");
    const removed = db.deleteTicket(id);
    if (!removed) return c.json({ error: "no such ticket" }, 404);
    noteStuckDependencies({ ticket: removed, reason: "it was deleted from the board" });
    const checkoutRoot = retireRootFor(removed);
    if (checkoutRoot) await retireWorktree(checkoutRoot, removed.id, removed.branch);
    return c.json({ ticket: removed });
  });

  /** The home repo and the repos attached to this board. */
  const execFileAsync = promisify(execFile);
  app.get("/api/repos", async (c) => {
    let home: { name: string; root: string } | null = null;
    try {
      await execFileAsync("git", ["-C", root, "rev-parse", "--show-toplevel"], { timeout: 3000 });
      home = { name: basename(root), root };
    } catch {
      // An ordinary folder is not the board's home repository.
    }
    return c.json({
      home,
      repos: db.listRepos(),
      folderPicker: repoPicker.available && c.get("principal").kind === "local",
    });
  });

  app.post("/api/repos/pick-folder", async (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "choosing a repository is available from the local board only" }, 403);
    }
    if (!repoPicker.available)
      return c.json({ error: "Folder picking is available on macOS only." }, 400);
    try {
      return c.json({ path: await repoPicker.pick() });
    } catch {
      return c.json({ error: "Could not open the folder picker. Please try again." }, 500);
    }
  });

  app.post("/api/repos", async (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "adding a repository is available from the local board only" }, 403);
    }
    const body = await c.req.json<{ path?: unknown }>().catch(() => ({}) as { path?: unknown });
    try {
      const folder = await validateRepoFolder(typeof body.path === "string" ? body.path : "", {
        home: root,
        existing: db.listRepos(),
        registryFile: repoRegistryFile,
      });
      const repo = db.addRepo({ name: folder.name, root: folder.root });
      return c.json({ repo }, 201);
    } catch (error) {
      if (error instanceof ProjectRepoError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  });

  /**
   * Detaches an added repo. Its cards are archived, not deleted, so their runs
   * and comments stay readable. Refused while one of them is in flight, because
   * its worktree lives in the repo being detached.
   */
  app.delete("/api/repos/:name", (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "removing a repository is available from the local board only" }, 403);
    }
    const name = c.req.param("name");
    if (!db.listRepos().some((repo) => repo.name === name)) {
      return c.json({ error: "no such repository" }, 404);
    }
    const busy = db
      .listTickets()
      .filter((ticket) => ticket.repo === name)
      .filter((ticket) => ticket.state === "in_progress" || runs.isRunning(ticket.id));
    if (busy.length > 0) {
      return c.json(
        {
          error: `${busy.length} ticket${busy.length === 1 ? " is" : "s are"} in progress in ${name}; stop ${busy.length === 1 ? "it" : "them"} before removing the repository`,
        },
        409,
      );
    }
    const archived = db.archiveRepoTickets(name);
    db.removeRepo(name);
    noteStuckDependencies();
    return c.json({ removed: name, archived: archived.length });
  });

  app.get("/api/tickets/:id/diff", (c) => {
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    const run = db.latestAgentRunWithDiff(ticket.id);
    return c.json(parseUnifiedDiff(run?.git_diff));
  });

  /** The local polling fallback: a board revision, never ticket content. */
  app.get("/api/rev", (c) =>
    c.json({ rev: db.revision(), live: liveRev }, 200, { "Cache-Control": "no-store" }),
  );

  /**
   * Content-free ticks. A ticket write and a live status change both bump a
   * counter; the page responds by refetching /api/snapshot with its ETag. No
   * ticket text, comment text or tool output rides this stream.
   */
  app.get("/api/ticks", (c) =>
    streamSSE(c, async (stream) => {
      let closed = false;
      const write = () => {
        if (closed) return;
        void stream.writeSSE({
          event: "tick",
          data: JSON.stringify({ rev: db.revision(), live: liveRev }),
        });
      };

      const unsubscribe = db.onChange(write);
      turnWatchers.add(write);
      runWatchers.add(write);

      stream.onAbort(() => {
        closed = true;
        unsubscribe();
        turnWatchers.delete(write);
        runWatchers.delete(write);
      });

      await stream.writeSSE({
        event: "hello",
        data: JSON.stringify({ rev: db.revision(), live: liveRev }),
      });

      // Keep the connection open; stream.onAbort is what ends it. The heartbeat
      // carries no data, which is the point.
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop
        await stream.sleep(15_000);
        if (closed) return;
        // oxlint-disable-next-line no-await-in-loop
        await stream.writeSSE({ event: "ping", data: "{}" });
      }
    }),
  );

  app.get("/api/terminal/sessions", (c) => {
    const denied = terminalOnly(c);
    if (denied) return denied;
    return c.json({ sessions: terminals.list() }, 200, { "Cache-Control": "no-store" });
  });

  app.post("/api/terminal/sessions", async (c) => {
    const denied = terminalOnly(c);
    if (denied) return denied;
    const body = (await c.req.json().catch(() => ({}))) as { cols?: unknown; rows?: unknown };
    try {
      const session = terminals.create({
        cols: asDimension(body.cols) ?? undefined,
        rows: asDimension(body.rows) ?? undefined,
      });
      return c.json({ session }, 201);
    } catch (cause) {
      return terminalRefusal(c, cause);
    }
  });

  app.post("/api/terminal/sessions/:id/input", async (c) => {
    const denied = terminalOnly(c);
    if (denied) return denied;
    const body = (await c.req.json().catch(() => ({}))) as { data?: unknown };
    if (typeof body.data !== "string" || body.data.length === 0) {
      return c.json({ error: "data is required" }, 400);
    }
    if (body.data.length > MAX_TERMINAL_INPUT_CHARS) {
      return c.json({ error: "that is too much to type at once" }, 413);
    }
    try {
      terminals.input(c.req.param("id"), body.data);
    } catch (cause) {
      return terminalRefusal(c, cause);
    }
    return c.body(null, 204);
  });

  app.post("/api/terminal/sessions/:id/resize", async (c) => {
    const denied = terminalOnly(c);
    if (denied) return denied;
    const body = (await c.req.json().catch(() => ({}))) as { cols?: unknown; rows?: unknown };
    const cols = asDimension(body.cols);
    const rows = asDimension(body.rows);
    if (
      cols === null ||
      rows === null ||
      cols < MIN_TERMINAL_COLS ||
      cols > MAX_TERMINAL_COLS ||
      rows < MIN_TERMINAL_ROWS ||
      rows > MAX_TERMINAL_ROWS
    ) {
      return c.json({ error: "cols and rows must be whole numbers that fit a window" }, 400);
    }
    try {
      terminals.resize(c.req.param("id"), cols, rows);
    } catch (cause) {
      return terminalRefusal(c, cause);
    }
    return c.json({ session: terminals.get(c.req.param("id")) });
  });

  app.delete("/api/terminal/sessions/:id", (c) => {
    const denied = terminalOnly(c);
    if (denied) return denied;
    if (!terminals.delete(c.req.param("id"))) return c.json({ error: "no such session" }, 404);
    return c.body(null, 204);
  });

  /**
   * The session's screen as it happens: a replay of what a reattaching reader
   * missed, then live bytes, then the shell's ending. One reader per tab is
   * normal, so every reader gets the same events.
   */
  app.get("/api/terminal/sessions/:id/output", (c) => {
    const denied = terminalOnly(c);
    if (denied) return denied;
    const id = c.req.param("id");
    if (!terminals.has(id)) return c.json({ error: "no such session" }, 404);

    return streamSSE(c, async (stream) => {
      let closed = false;
      let finish = () => {};
      const ended = new Promise<void>((resolve) => {
        finish = resolve;
      });

      let unsubscribe = () => {};
      try {
        unsubscribe = terminals.subscribe(id, (event) => {
          if (closed) return;
          void stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
          // A shell that has ended has nothing left to say; the panel shows
          // "exited" and stops reconnecting.
          if (event.type === "exit") finish();
        });
      } catch {
        closed = true;
        return;
      }

      stream.onAbort(() => {
        closed = true;
        unsubscribe();
        finish();
      });

      await ended;
      closed = true;
      unsubscribe();
    });
  });

  // Programmatic surface. The board has no creation UI in M1; the orchestrator
  // and the tests are the only callers.
  /**
   * What the person said in the conversation a card came from, as one line for
   * the run. Their answers to the planner's questions are cut off each message:
   * the card already carries each one as a "Planner decision" line.
   */
  const originalIntentOf = (conversationId: unknown): string | undefined => {
    const conversation =
      typeof conversationId === "string" ? db.getConversation(conversationId) : null;
    return conversation?.messages
      .filter((message) => message.role === "user")
      .map((message) =>
        (message.content.split(ANSWERS_HEADING)[0] ?? "").replace(/\s+/g, " ").trim(),
      )
      .filter(Boolean)
      .join(" | ")
      .slice(0, 2_000);
  };

  app.post("/api/tickets", async (c) => {
    const body = await c.req.json<Partial<NewTicket>>().catch(() => ({}) as Partial<NewTicket>);
    if (!body.title?.trim()) return c.json({ error: "title is required" }, 400);
    const attachments = attachmentPaths(body.attachments);
    if (!attachments) return c.json({ error: "those screenshots are not the board's" }, 400);
    const draft = body as Partial<NewTicket> & Record<string, unknown>;
    // A card for a project repo runs in that repo's checkout. A name this board
    // does not have is refused: the card would have nowhere to run.
    const named =
      typeof draft.board === "string" && draft.board.trim()
        ? draft.board.trim()
        : typeof body.repo === "string" && body.repo.trim()
          ? body.repo.trim()
          : null;
    if (named && !db.listRepos().some((repo) => repo.name === named)) {
      return c.json({ error: `${named} is not a repository on this board` }, 400);
    }
    const developerHarness =
      typeof body.developer_harness === "string" ? body.developer_harness.trim() : "";
    if (developerHarness && unknownHarness(developerHarness))
      return c.json({ error: "Unknown developer harness" }, 400);
    const originalIntent = originalIntentOf(draft.conversationId);
    const goal = asText(body.goal);
    // Refused rather than dropped: a card that lost a dependency would start early.
    const dependsOn: unknown = body.depends_on ?? [];
    if (
      !Array.isArray(dependsOn) ||
      !dependsOn.every((id): id is string => typeof id === "string" && Boolean(db.getTicket(id)))
    ) {
      return c.json({ error: "depends_on must list tickets on this board" }, 400);
    }

    const sourceConversation =
      typeof draft.conversationId === "string" ? db.getConversation(draft.conversationId) : null;
    const ticket = db.createTicket({
      conversation_id: sourceConversation?.id ?? null,
      depends_on: dependsOn,
      title: body.title.trim(),
      goal,
      out_of_scope: asText(body.out_of_scope),
      acceptance: asText(body.acceptance),
      attachments,
      verify: normaliseVerify(body.verify),
      likely_files: Array.isArray(body.likely_files)
        ? body.likely_files.filter((file): file is string => typeof file === "string")
        : [],
      plan: typeof body.plan === "string" ? body.plan : null,
      context: [
        ...(Array.isArray(body.context)
          ? body.context.filter((line): line is string => typeof line === "string")
          : []),
        ...(originalIntent
          ? [`Original user intent: ${originalIntent}`]
          : body.quick === true && goal
            ? [`Original user intent: ${goal}`]
            : []),
        ...(["decided", "assumed"] as const).flatMap((field) => {
          const values = draft[field];
          return Array.isArray(values)
            ? values
                .filter((line): line is string => typeof line === "string" && Boolean(line.trim()))
                .map(
                  (line) => `Planner ${field === "decided" ? "decision" : "assumption"}: ${line}`,
                )
            : [];
        }),
        // The planner's one-line paraphrase, only when the person's own words
        // are not on the card already.
        ...(!originalIntent && typeof draft.rationale === "string" && draft.rationale.trim()
          ? [`User intent: ${draft.rationale.trim()}`]
          : []),
      ],
      repo: named,
      quick: body.quick === true,
      thinking: asThinking(body.thinking) ?? null,
      model: typeof body.model === "string" ? body.model.trim().slice(0, 200) || null : null,
      developer_harness: developerHarness || null,
      planner_harness: (() => {
        const source =
          typeof draft.conversationId === "string"
            ? db.getConversation(draft.conversationId)
            : null;
        if (source?.kind === "task") return source.plannerHarness ?? null;
        if (body.quick === true) {
          const requested = typeof draft.plannerHarness === "string" ? draft.plannerHarness : "";
          if (requested && !unknownHarness(requested)) return requested.trim();
          const saved = db.getBoardSettings().plannerHarness ?? "";
          return saved && !unknownHarness(saved) ? saved : null;
        }
        return null;
      })(),
      skills: body.skills,
    });
    return c.json({ ticket }, 201);
  });

  /**
   * Run the parked-spec pass now. The allocator does this on its own; the route
   * exists for a person or a client that wants to retry without waiting for
   * another card to move.
   */
  app.post("/api/tickets/:id/prepare", async (c) => {
    const id = c.req.param("id");
    const ticket = db.getTicket(id);
    if (!ticket) return c.json({ error: `no ticket ${id}` }, 404);
    if (ticket.state !== "todo") {
      return c.json({ error: "only a ticket in Todo can be prepared" }, 409);
    }
    if (!ticket.quick) db.markQuick(id);
    await scheduleTickets();
    return c.json({ ticket: db.getTicket(id) ?? ticket });
  });

  app.post("/api/tickets/:id/confirm", async (c) => {
    const body = await c.req.json<{ quick?: unknown }>().catch(() => ({}) as { quick?: unknown });
    const id = c.req.param("id");
    const existing = db.getTicket(id);
    if (!existing) return c.json({ error: `no ticket ${id}` }, 404);

    // Quick is a property of the ticket, but a caller may set it on the confirm
    // request when the card was created moments earlier. Everything else keeps
    // the ordinary spec gate.
    const quick = existing.quick || body.quick === true;
    if (quick && !existing.quick) db.markQuick(id);
    const current = db.getTicket(id) ?? existing;

    if (quick && !checkSpec(current).ok) {
      // Park in Todo without queueing. The allocation pass fills the gaps and
      // only then moves it to Queued, so a gapped card never claims a slot.
      const parked = db.confirmTicket(id, { allowIncomplete: true });
      // Start the prepare pass after this response, so the person sees the card
      // parked first and a slow planner cannot fail the confirm.
      setTimeout(() => void scheduleTickets(), 0);
      return c.json({ ticket: db.getTicket(id) ?? parked });
    }

    const confirmed = db.confirmTicket(id);
    // Confirming is permission to run, so the ticket enters the allocation
    // queue immediately. The allocator starts it if a slot is free. A card with
    // dependencies stays in Todo until the allocation pass finds them merged.
    if (!confirmed.depends_on?.length) {
      db.transition(confirmed.id, "queued", { profile: confirmed.profile ?? "developer" });
    }
    await scheduleTickets();
    return c.json({ ticket: db.getTicket(confirmed.id) ?? confirmed });
  });

  app.get("/api/orchestrator", (c) => {
    const id = asConversationId(c.req.query("conversationId"));
    if (!id) return c.json({ conversation: db.activeConversation() });
    const conversation = db.getConversation(id);
    if (!conversation) return c.json({ error: "no such conversation" }, 404);
    return c.json({ conversation });
  });

  /** Chat mode's thread list: panel conversations only, wizard sessions never list. */
  app.get("/api/orchestrator/threads", (c) => c.json({ conversations: db.listThreads() }));

  app.post("/api/orchestrator/threads", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const environment = body.environment === undefined ? "local" : body.environment;
    if (environment !== "local" && environment !== "worktree") {
      return c.json({ error: "environment must be local or worktree" }, 400);
    }
    // The project picked for this thread: null is the home folder, a name must
    // be a repo already attached to this board (add one via POST /api/repos).
    const repoInput = body.repo === undefined ? null : body.repo;
    if (repoInput !== null && (typeof repoInput !== "string" || !repoInput.trim())) {
      return c.json({ error: "repo must be a repository name or null" }, 400);
    }
    const repo = typeof repoInput === "string" ? repoInput.trim() : null;
    if (repo !== null && !db.listRepos().some((item) => item.name === repo)) {
      return c.json({ error: `no such repository: ${repo}` }, 400);
    }
    // Reuses an untouched draft instead of stacking another empty thread;
    // see ZelioDb.newThread.
    return c.json({ conversation: db.newThread(environment, repo) });
  });

  app.post("/api/orchestrator/threads/fork", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const id = asConversationId(body.conversationId);
    if (!id) return c.json({ error: "conversationId is required" }, 400);
    const conversation = db.forkConversation(id);
    if (!conversation) return c.json({ error: "no such thread" }, 404);
    return c.json({ conversation });
  });

  app.post("/api/orchestrator/threads/meta", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const id = asConversationId(body.conversationId);
    if (!id) return c.json({ error: "conversationId is required" }, 400);
    const patch: {
      title?: string;
      pinned?: boolean;
      archived?: boolean;
      environment?: "local" | "worktree";
      repo?: string | null;
    } = {};
    if (body.title !== undefined) {
      if (typeof body.title !== "string" || !body.title.trim()) {
        return c.json({ error: "title must be a non-empty string" }, 400);
      }
      patch.title = body.title.trim().slice(0, 200);
    }
    if (body.pinned !== undefined) {
      if (typeof body.pinned !== "boolean")
        return c.json({ error: "pinned must be a boolean" }, 400);
      patch.pinned = body.pinned;
    }
    if (body.environment !== undefined) {
      if (body.environment !== "local" && body.environment !== "worktree") {
        return c.json({ error: "environment must be local or worktree" }, 400);
      }
      patch.environment = body.environment;
    }
    if (body.repo !== undefined) {
      // Re-pointing a fresh thread at another project, before its first
      // message: the name must be an attached repo (null = home folder),
      // and a thread that has started is dedicated for good.
      if (body.repo !== null && (typeof body.repo !== "string" || !body.repo.trim())) {
        return c.json({ error: "repo must be a repository name or null" }, 400);
      }
      const repo = typeof body.repo === "string" ? body.repo.trim() : null;
      if (repo !== null && !db.listRepos().some((item) => item.name === repo)) {
        return c.json({ error: `no such repository: ${repo}` }, 400);
      }
      const existing = db.listThreads().find((thread) => thread.id === id);
      if (existing && existing.messages > 0) {
        return c.json({ error: "project is locked once the thread starts" }, 400);
      }
      patch.repo = repo;
    }
    if (body.archived !== undefined) {
      if (typeof body.archived !== "boolean") {
        return c.json({ error: "archived must be a boolean" }, 400);
      }
      patch.archived = body.archived;
    }
    const conversation = db.setThreadMeta(id, patch);
    if (!conversation) return c.json({ error: "no such thread" }, 404);
    return c.json({ conversation });
  });

  app.get("/api/repo", async (c) => c.json(await repoStatus()));

  /** Manual rebuild, for when the map is wrong and the person knows better. */
  app.post("/api/repo/reindex", async (c) => {
    await ensureIndex(true);
    return c.json(await repoStatus());
  });

  /**
   * What dictation can do right now. The board asks when the dialog opens,
   * because "the model is not downloaded" and "whisper.cpp is not installed"
   * are different sentences and only one of them has a button.
   */
  app.get("/api/voice", async (c) => c.json(await voice.status()));

  /**
   * The one-time model fetch, on its own route. It is the only part of
   * dictation that touches the network, and 142 MB is not something a
   * transcription request should do while somebody waits with a sentence
   * already in their head.
   */
  app.post("/api/voice/prepare", async (c) => c.json(await voice.prepare()));

  /**
   * A recorded WAV in, the words out. The audio is written to a temp file and
   * deleted in a `finally`, so nothing said into the microphone outlives the
   * request that carried it.
   */
  app.post("/api/voice/transcribe", async (c) => {
    if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("audio/")) {
      return c.json({ error: "send audio/wav" }, 415);
    }

    // Checked before the body is read: a 200 MB upload should cost the sender
    // bandwidth, not this process's memory.
    const declared = Number(c.req.header("content-length"));
    if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) {
      return c.json({ error: "that recording is too long" }, 413);
    }

    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.byteLength > MAX_AUDIO_BYTES) {
      return c.json({ error: "that recording is too long" }, 413);
    }
    if (!isWav(body)) {
      return c.json({ error: "only WAV is accepted; the board sends 16 kHz mono" }, 415);
    }

    return c.json({ text: await voice.transcribe(body) });
  });

  /**
   * A screenshot on its way to a planner turn. The browser sends the file's own
   * bytes; the bytes decide whether it is an image, not the content-type. The
   * file lands in the board's state directory, because a later ticket run needs
   * a path a process can read in a worktree it does not share with this request.
   */
  app.post("/api/attachments", async (c) => {
    const declared = imageMime(c.req.header("content-type"));
    if (!declared) {
      return c.json({ error: "send a png, jpeg, webp or gif" }, 415);
    }

    // Checked before the body is read, for the same reason the audio route does:
    // a huge upload should cost the sender bandwidth, not this process's memory.
    const length = Number(c.req.header("content-length"));
    if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) {
      return c.json({ error: "that image is too large" }, 413);
    }

    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      return c.json({ error: "that image is too large" }, 413);
    }
    if (bytes.byteLength === 0) return c.json({ error: "the image is empty" }, 400);

    const sniffed = sniffImage(bytes);
    if (!sniffed) return c.json({ error: "that file is not an image" }, 415);

    return c.json({ attachment: await saveAttachment(root, bytes, sniffed) }, 201);
  });

  /**
   * Screenshots a person decided not to use. Only the board's own paths are
   * touched, so a malformed body cannot turn this into a file-delete endpoint.
   */
  app.delete("/api/attachments", async (c) => {
    const body = await c.req.json<{ paths?: unknown }>().catch(() => ({}) as { paths?: unknown });
    const paths = attachmentPaths(body.paths);
    if (!paths) return c.json({ error: "those screenshots are not the board's" }, 400);
    await deleteAttachments(root, paths);
    return c.json({ deleted: paths.length });
  });

  /**
   * One planner turn, whichever door the person came through. Both doors share
   * it because the rules that matter — the message cap, the handoff, one turn in
   * flight, the transcript — are rules about the turn, not about the route.
   */
  /**
   * The conversation a route was told to act on, or the panel's own chat when it
   * was not told. `null` means the id was given and is not there.
   */
  const addressedConversation = (value: unknown): Conversation | null => {
    const id = asConversationId(value);
    return id ? db.getConversation(id) : db.activeConversation();
  };

  const planTurn = async (
    text: string,
    options: {
      mode?: PlanMode;
      answers?: PlanAnswer[];
      conversationId?: string;
      /** Screenshots the person attached, relative to the repo root. */
      attachments?: string[];
      /**
       * This turn's planner thinking, when the door let the person choose it.
       * Absent means the board setting, then the CLI/env default.
       */
      thinking?: ThinkingLevel;
      /**
       * This turn's planner model, when the dialog sent one. Absent means the
       * saved planner model for the effective harness.
       */
      model?: string;
      /** This turn's planner harness, when the dialog picked one. Absent means the board's. */
      harness?: string;
      /** Chat mode only: reply deltas as they arrive, for the streaming route. */
      onDelta?: (delta: string) => void;
    } = {},
  ): Promise<Conversation> => {
    // Read before the turn takes the lock: a screenshot that vanished is this
    // request's error, not a turn that has to be waited out by the next person.
    const attachments = options.attachments ?? [];
    const images = attachments.length > 0 ? await readAttachmentImages(root, attachments) : [];
    if (planning) throw new AlreadyPlanningError();
    planning = true;
    publish({ label: "Thinking", tool: null });
    const startedAt = Date.now();
    // The intake and the draft are two rows; each one is timed from its own start.
    let rowStartedAt = startedAt;
    let indexMs = 0;
    let stats: TurnStats = EMPTY_TURN_STATS;
    let kind = "panel";
    let door: string | null = options.mode ?? null;
    let session = options.conversationId ?? "";

    /**
     * One row per turn. It never throws: a measurement that can fail a turn is a
     * measurement that changes the thing it measures.
     */
    const measure = (outcome: {
      ok: boolean;
      error?: string;
      questions?: number;
      cards?: number;
      /** What the model wrote, when the turn failed on that text. */
      output?: string | null;
    }) => {
      try {
        db.recordPlannerTurn(
          {
            conversation_id: session,
            kind,
            mode: door,
            ok: outcome.ok,
            error: outcome.error ?? null,
            duration_ms: Date.now() - rowStartedAt,
            index_ms: indexMs,
            first_event_ms: stats.firstEventMs,
            harness_ms: stats.harnessMs,
            tool_calls: stats.toolCalls,
            tool_errors: stats.toolErrors,
            tool_budget: stats.toolBudget,
            capped: stats.capped,
            prompt_chars: stats.promptChars,
            output_chars: stats.outputChars,
            questions: outcome.questions ?? 0,
            cards: outcome.cards ?? 0,
            started_at: new Date(rowStartedAt).toISOString(),
          },
          outcome.output ?? null,
        );
      } catch {
        // The log is diagnostics; losing one row must never lose the turn.
      }
    };

    try {
      // Which chat this turn belongs to. The panel writes into the board's active
      // conversation; a wizard writes into its own session, so a person drafting
      // a ticket never finds the questions they answered sitting in the chat
      // they have with the orchestrator.
      const target = options.conversationId
        ? db.getConversation(options.conversationId)
        : db.activeConversation();
      if (!target) throw new UnknownConversationError(options.conversationId ?? "");
      kind = target.kind ?? "panel";
      session = target.id;
      // The route cannot see the door the person came through, so a wizard's
      // answer turn takes its doctrine from the conversation it writes into.
      const mode = options.mode ?? (kind === "task" ? "new-task" : undefined);
      door = mode ?? null;

      // Project repos matter only to the new-task dialog. Every repo on this board
      // is a candidate for the intake and for the draft: there is nothing to ask.
      const candidates = kind === "task" ? linkedBoards() : [];
      const included = candidates.map((repo) => repo.name);
      const repoBriefs = candidates.map(briefOf);
      const forDraft = (findings: ResearchFinding[] | undefined) =>
        findings?.filter((finding) => !finding.board || included.includes(finding.board));

      // What the person chose travels in their own turn, so the planner reads it
      // and the cards are written from the same source below.
      const answered =
        options.answers && options.answers.length > 0
          ? resolveAnswers(target.plan, options.answers)
          : EMPTY_ANSWERS;
      const said = answered.block ? `${text}\n\n${answered.block}` : text;

      let conversation = target;
      // Accepted cards are tickets. Without them the planner re-proposes
      // work the person already said yes to, in the same words.
      const board: BoardTicket[] = db.listTickets().map((ticket) => ({
        id: ticket.id,
        title: ticket.title,
        state: ticket.state,
      }));
      let draft = conversation.plan;
      let handoff: Handoff | null =
        conversation.summary && conversation.summaryFrom
          ? { conversationId: conversation.summaryFrom, summary: conversation.summary }
          : null;

      if (conversation.messages.length >= MAX_MESSAGES) {
        const ended = conversation;
        const count = ended.messages.length;
        let summary: string;

        // The summary is an optimisation, never a gate. A failed or slow pass
        // still hands the new chat a deterministic record and lets the turn run.
        try {
          summary = await runSummary({
            messages: ended.messages,
            plan: ended.plan,
            board,
            conversationId: ended.id,
            priorSummary: ended.summaryFrom ? (ended.summary ?? null) : null,
            onStatus: publish,
          });
          if (!summary.trim()) {
            throw new OrchestratorError("output", "the summariser returned nothing");
          }
        } catch {
          summary = fallbackHandoff({
            messages: ended.messages,
            plan: ended.plan,
            board,
            conversationId: ended.id,
            priorSummary: ended.summaryFrom ? (ended.summary ?? null) : null,
          });
        }

        // The old row keeps its own final summary. The new row inherits it so
        // every later turn in this chat still knows what carried over. A wizard
        // session hands off as a wizard session: the continuation is still not
        // the panel's chat.
        db.setSummary(ended.id, summary, null);
        const fresh = db.newConversation(
          { summary, from: ended.id },
          ended.kind ?? "panel",
          ended.environment ?? "local",
          ended.repo ?? null,
        );
        db.appendMessage(
          "assistant",
          `Continuing in a new chat — ${count} messages carried over.`,
          "note",
          fresh.id,
        );
        conversation = db.appendMessage("user", said, "message", fresh.id);
        draft = ended.plan;
        handoff = { conversationId: ended.id, summary, messageCount: count };
      } else {
        conversation = db.appendMessage("user", said, "message", conversation.id);
      }

      const requestedHarness = options.harness || target.plannerHarness || undefined;
      const turnChoice = plannerChoice(
        requestedHarness,
        options.model !== undefined
          ? options.model
          : requestedHarness === target.plannerHarness
            ? (target.plannerModel ?? undefined)
            : undefined,
      );

      // The reading starts with the request, from the original description only:
      // a code search here, and scouts for any linked repo the intake names.
      const intakeReading =
        mode === "intake" ? startSearch(conversation.id, text, turnChoice) : undefined;
      // With no linked repo there is nothing for the intake to decide that the
      // draft cannot: the search has already read, so the first pass is the draft.
      const merged = mode === "intake" && candidates.length === 0;

      // Waiting here is usually free: the index is built at startup and the
      // head check is one git call. When it is not free — a first run, or a
      // checkout that just changed — the build is minutes of silence with no
      // harness to report anything, so the turn says what it is waiting for.
      const indexStarted = Date.now();
      // Chat is board-free: no repo index brief, no ticket list. It starts
      // answering immediately; the board connection arrives later via MCP.
      const index =
        mode === "chat"
          ? null
          : await ensureIndex(false, () => publish({ label: "Indexing the repo", tool: "index" }));
      indexMs = Date.now() - indexStarted;
      const brief = index ? renderBrief(index) : "";

      // One planner run. Its stats are its own, so the row it writes is too.
      const planOnce = async (passMode: PlanMode | undefined, findings?: ResearchFinding[]) => {
        stats = EMPTY_TURN_STATS;
        // The intake decides, it does not read at length: its level is capped in
        // this one place so the injected test planner and the real one agree.
        const level = options.thinking ?? plannerThinkingForTurn();
        const passThinking =
          passMode === "intake" ? capThinking(level, INTAKE_THINKING_CAP) : level;
        const planned = await runPlan(
          conversation.messages,
          brief,
          draft,
          board,
          publish,
          handoff,
          passMode,
          (measured) => {
            stats = measured;
          },
          attachments,
          images,
          passThinking,
          findings,
          // What is left of the request, not a fresh clock per pass: the intake,
          // the scouts and the draft share one deadline, and the planner is told it.
          Math.max(MIN_PASS_MS, PLAN_TURN_DEADLINE_MS - (Date.now() - startedAt)),
          repoBriefs,
          turnChoice.model,
          turnChoice.command,
          options.onDelta,
          // A repo-dedicated thread spawns (and its tools read) in that repo;
          // a repo detached since creation falls back to the home folder.
          target.repo
            ? (db.listRepos().find((item) => item.name === target.repo)?.root ?? root)
            : undefined,
        );
        conversation = db.setConversationPlannerChoice(
          conversation.id,
          turnChoice.command,
          turnChoice.model || null,
        );
        // The real orchestrator already filters card models against this pass's
        // developer brief. Do not make intake or injected planners discover a
        // model list just to repeat that check; ticket runs and plan edits each
        // validate against their authoritative harness before use.
        return planned;
      };

      // Saves what the planner decided. Research is a planner input, not part of
      // the plan the dialog reads, so it is not stored.
      const store = (drafted: Plan) => {
        // Card identity is the server's, not the model's: the draft it just wrote
        // has to line up with the draft a person may already be editing.
        const assigned = assignIds(drafted, draft);
        // Clamped again here on purpose: a fifth question costs the person attention.
        const next = { ...assigned, questions: normaliseQuestions(assigned.questions) };
        // A card for a repository that is not on this board has nowhere to run.
        // It is dropped, and the reply says so.
        const strays = next.cards.filter((card) => card.board && !included.includes(card.board));
        // The workflow's checks run after every turn on this board; a card that
        // repeats them reports each one twice. A linked board has its own workflow.
        const workflowCommands = (db.getStageWorkflow("in_progress")?.checks ?? []).map(
          (check) => check.command,
        );
        const onBoard = next.cards
          .filter((card) => !card.board || included.includes(card.board))
          .map((card) =>
            card.board ? card : { ...card, verify: cardVerify(card.verify, workflowCommands) },
          );
        // A card cannot wait for one that was dropped, and the person is told so.
        const present = new Set(onBoard.map((card) => card.id));
        const kept = pruneDependencies(
          onBoard.map((card) =>
            card.depends_on?.some((id) => !present.has(id))
              ? {
                  ...card,
                  assumed: [
                    ...card.assumed,
                    "depends_on: a card it waited for was left out, so it will not wait for that one",
                  ],
                }
              : card,
          ),
        );
        const cards = answered.decided.length > 0 ? applyDecided(kept, answered.decided) : kept;
        const reply =
          strays.length > 0
            ? `${next.reply} (Left out ${strays.length === 1 ? "a card" : `${strays.length} cards`} for ${[
                ...new Set(strays.map((card) => card.board)),
              ].join(", ")}: that repository is not on this board.)`.trim()
            : next.reply;
        // The assistant turn is the prose. Questions live in `plan` and are drawn as cards.
        if (reply)
          db.appendMessage(
            "assistant",
            reply,
            "message",
            conversation.id,
            Date.now() - startedAt,
            stats.actions ?? null,
          );
        const saved = db.setPlan(
          {
            reply,
            questions: next.questions,
            cards,
            ...(included.length > 0 ? { boards: included } : {}),
          },
          conversation.id,
        );
        return { saved, questions: next.questions.length, cards: cards.length };
      };

      // A draft reads what the request started: the merged first pass its own
      // search, an answer turn what its intake began. The reading stays until it
      // expires, so a second round of answers or a comment on the draft reads it too.
      const pass = merged ? "new-task" : mode;
      if (merged) door = "new-task";
      const reading = merged
        ? intakeReading
        : mode === "new-task"
          ? pendingResearch.get(target.id)
          : undefined;
      const findings = reading ? withNotes(forDraft(await awaitReading(reading))) : undefined;

      const drafted = await planOnce(pass, findings);
      if (pass === "intake") {
        // The intake names the repos the work may touch. A scout starts reading
        // each one now, so the draft has its findings without asking the person.
        const onBoard = new Set(candidates.map((repo) => repo.name));
        // Capped: a request that names more repos than this is a project, and
        // each scout is a model run the person waits on.
        const named = [...new Set(drafted.boards ?? [])]
          .filter((name) => onBoard.has(name))
          .slice(0, MAX_REPO_SCOUTS);
        extendResearch(
          conversation.id,
          named.map((name) => linkedBoardQuestion(name, text)),
          turnChoice,
        );
      }
      let outcome: ReturnType<typeof store>;
      if (pass !== "intake") {
        outcome = store(drafted);
      } else {
        // The reading has been running since the request arrived.
        if (normaliseQuestions(drafted.questions).length > 0) {
          outcome = store({ ...drafted, cards: [] });
        } else {
          // Nothing to ask and nothing drafted: the intake's row is recorded, then
          // the draft waits for the reading in this same request.
          measure({ ok: true });
          // The map, not `intakeReading`: linked-repo scouts may have started a
          // reading of their own when this board searches nothing.
          const started = pendingResearch.get(conversation.id);
          const readFirst = started ? withNotes(forDraft(await awaitReading(started))) : undefined;
          door = "new-task";
          rowStartedAt = Date.now();
          indexMs = 0;
          outcome = store(await planOnce("new-task", readFirst));
        }
      }
      session = conversation.id;
      measure({ ok: true, questions: outcome.questions, cards: outcome.cards });
      return outcome.saved;
    } catch (cause) {
      // A failed turn is the most interesting row in the log: it is the only one
      // that says how long the person waited for nothing.
      // The planner's session is ephemeral, so the row is the only place an
      // unreadable block survives to be looked at.
      measure({
        ok: false,
        error: describeError(cause),
        output: cause instanceof OrchestratorError ? cause.output : null,
      });
      throw cause;
    } finally {
      planning = false;
      publish(null);
    }
  };

  /**
   * The server owns the transcript. The client sends one message and gets the
   * whole conversation back, so a second tab, a reload, or a failed run all end
   * up reading the same record instead of a client-side copy of it.
   */
  app.post("/api/orchestrator/messages", async (c) => {
    const body = await c.req
      .json<{
        text?: unknown;
        answers?: unknown;
        conversationId?: unknown;
        attachments?: unknown;
        thinking?: unknown;
        model?: unknown;
        harness?: unknown;
      }>()
      .catch(
        () =>
          ({}) as {
            text?: unknown;
            answers?: unknown;
            conversationId?: unknown;
            attachments?: unknown;
            thinking?: unknown;
            model?: unknown;
            harness?: unknown;
          },
      );
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const thinking = asThinking(body.thinking);
    const badHarness = unknownHarness(body.harness);

    if (!text) return c.json({ error: "text is required" }, 400);
    if (thinking === null) return c.json({ error: "unknown thinking level" }, 400);
    if (badHarness) return c.json({ error: `unknown harness: ${badHarness}` }, 400);
    if (text.length > MAX_MESSAGE_CHARS)
      return c.json({ error: `message is limited to ${MAX_MESSAGE_CHARS} characters` }, 400);
    const attachments = attachmentPaths(body.attachments);
    if (!attachments) return c.json({ error: "those screenshots are not the board's" }, 400);

    try {
      return c.json({
        conversation: await planTurn(text, {
          answers: asAnswers(body.answers),
          conversationId: asConversationId(body.conversationId),
          attachments,
          thinking: thinking ?? undefined,
          model: typeof body.model === "string" ? body.model.trim() : undefined,
          harness: typeof body.harness === "string" ? body.harness.trim() || undefined : undefined,
        }),
      });
    } catch (cause) {
      return turnRefusal(c, cause);
    }
  });

  /**
   * Chat mode's streaming door: the same turn as /messages, but in chat mode
   * (board-free doctrine, no draft) with reply deltas pushed as SSE so the
   * words arrive as the agent writes them, not all at once at the end.
   */
  app.post("/api/orchestrator/chat/stream", async (c) => {
    const body = await c.req
      .json<{
        text?: unknown;
        conversationId?: unknown;
        thinking?: unknown;
        model?: unknown;
        harness?: unknown;
      }>()
      .catch(
        () =>
          ({}) as {
            text?: unknown;
            conversationId?: unknown;
            thinking?: unknown;
            model?: unknown;
            harness?: unknown;
          },
      );
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const thinking = asThinking(body.thinking);
    const badHarness = unknownHarness(body.harness);
    if (!text) return c.json({ error: "text is required" }, 400);
    if (thinking === null) return c.json({ error: "unknown thinking level" }, 400);
    if (badHarness) return c.json({ error: `unknown harness: ${badHarness}` }, 400);
    if (text.length > MAX_MESSAGE_CHARS)
      return c.json({ error: `message is limited to ${MAX_MESSAGE_CHARS} characters` }, 400);

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: Record<string, unknown>) =>
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        try {
          const conversation = await planTurn(text, {
            mode: "chat",
            conversationId: asConversationId(body.conversationId),
            thinking: thinking ?? undefined,
            model: typeof body.model === "string" ? body.model.trim() : undefined,
            harness:
              typeof body.harness === "string" ? body.harness.trim() || undefined : undefined,
            onDelta: (delta) => send({ type: "delta", text: delta }),
          });
          send({ type: "done", conversation });
        } catch (cause) {
          send({
            type: "error",
            error: cause instanceof Error ? cause.message : "the orchestrator failed",
          });
        }
        controller.close();
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  });

  /**
   * The way into the planner from the new-task wizard: a description, not a
   * title. It is one message to the planner — the wizard holds the person in
   * the dialog and the turn comes back with questions and cards — so it carries
   * one message's cap rather than a title's.
   */
  app.post("/api/orchestrator/planner-question", async (c) => {
    const body = await c.req.json<{ conversationId?: unknown }>().catch(() => ({}));
    const id =
      "conversationId" in body && typeof body.conversationId === "string"
        ? body.conversationId
        : "";
    const conversation = id ? db.getConversation(id) : null;
    if (!conversation?.plan?.questions.some((question) => question.options.length > 0)) {
      return c.json({ error: "No planner option is waiting" }, 409);
    }
    // A board nobody signed in has no phone to alert. That is the normal case,
    // not a failure worth a warning on every planner question.
    if (account && !(await account().catch(() => null))) {
      return c.json({ status: "skipped", reason: "signed_out" });
    }
    try {
      if (!phone?.plannerQuestion)
        return c.json({ error: "Phone alert unavailable: cloud relay is disconnected" }, 503);
      await phone.plannerQuestion(id);
      return c.json({ status: "accepted" });
    } catch (cause) {
      return c.json(
        { error: cause instanceof Error ? cause.message : "Phone alert unavailable" },
        503,
      );
    }
  });

  app.post("/api/orchestrator/intent", async (c) => {
    const body = await c.req
      .json<{
        text?: unknown;
        attachments?: unknown;
        thinking?: unknown;
        model?: unknown;
        harness?: unknown;
      }>()
      .catch(
        () =>
          ({}) as {
            text?: unknown;
            attachments?: unknown;
            thinking?: unknown;
            model?: unknown;
            harness?: unknown;
          },
      );
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const thinking = asThinking(body.thinking);
    const badHarness = unknownHarness(body.harness);

    if (!text) return c.json({ error: "a description is required" }, 400);
    if (thinking === null) return c.json({ error: "unknown thinking level" }, 400);
    if (badHarness) return c.json({ error: `unknown harness: ${badHarness}` }, 400);
    if (text.length > MAX_MESSAGE_CHARS) {
      return c.json({ error: "that description is too long" }, 400);
    }
    const attachments = attachmentPaths(body.attachments);
    if (!attachments) return c.json({ error: "those screenshots are not the board's" }, 400);

    // A fresh session, not the panel's chat. The wizard's questions and the
    // card it drafts belong to this description, and the person confirming it
    // is not having a conversation with the orchestrator while they do it.
    // The row is kept afterwards: it is the record of why the ticket exists.
    const session = db.newTaskConversation();
    try {
      return c.json({
        conversation: await planTurn(`(new task) ${text}`, {
          mode: "intake",
          conversationId: session.id,
          attachments,
          thinking: thinking ?? undefined,
          model: typeof body.model === "string" ? body.model.trim() : undefined,
          harness: typeof body.harness === "string" ? body.harness.trim() || undefined : undefined,
        }),
      });
    } catch (cause) {
      // The client never got this session's id, so nothing can ever address it.
      // A failed first turn leaves a row nobody can see and nobody can close.
      pendingResearch.delete(session.id);
      db.deleteConversation(session.id);
      return turnRefusal(c, cause);
    }
  });

  /**
   * Edits made while reviewing a draft. They are part of the draft: a person
   * who corrects an acceptance criterion has decided it, so the next turn must
   * see their wording, not the model's.
   */
  app.put("/api/orchestrator/plan", async (c) => {
    const body = await c.req
      .json<{ cards?: unknown; conversationId?: unknown }>()
      .catch(() => ({}) as { cards?: unknown; conversationId?: unknown });
    const conversation = addressedConversation(body.conversationId);
    if (!conversation) return c.json({ error: "no such conversation" }, 404);
    if (!conversation.plan) return c.json({ error: "there is no draft to edit" }, 409);
    if (!Array.isArray(body.cards)) return c.json({ error: "cards must be a list" }, 400);

    const cards = body.cards.map((card) => normaliseCard((card ?? {}) as Partial<DraftCard>));
    if (cards.length > MAX_CARDS) return c.json({ error: "too many cards" }, 400);

    // Ids stay the server's: an edit is not a new card, so a card without a
    // known id is refused rather than silently minted a fresh one.
    const known = new Set(conversation.plan.cards.map((card) => card.id));
    if (cards.some((card) => !known.has(card.id))) {
      return c.json({ error: "a card lost its id" }, 409);
    }

    // A model the developer harness does not list is cleared, as a planner turn
    // clears it, so the card shows the default instead of a model it cannot run.
    const plannerHarness = conversation.plannerHarness ?? undefined;
    if (cards.some((card) => card.developer_harness && unknownHarness(card.developer_harness)))
      return c.json({ error: "Unknown developer harness" }, 400);
    const filteredCards = await Promise.all(
      cards.map(async (card) => {
        const developer = card.developer_harness
          ? {
              ...(await developerBrief(plannerHarness)),
              models: hiddenModels(
                card.developer_harness,
                await harnessModels(card.developer_harness),
              ),
            }
          : await developerBrief(plannerHarness);
        return keepListedModels({ ...conversation.plan!, cards: [card] }, developer).cards[0]!;
      }),
    );
    // Removing a card also removes the others' wait on it.
    const filteredPlan = { ...conversation.plan, cards: pruneDependencies(filteredCards) };
    return c.json({
      conversation: db.setPlan(filteredPlan, conversation.id),
    });
  });

  /** "New chat": a new row, so the old transcript can still be read later. */
  app.post("/api/orchestrator/reset", (c) => c.json({ conversation: db.newConversation() }));

  /**
   * The cards were created (or kept as drafts), so the review is over. Say so in
   * the transcript: the panel goes back to being a chat, and six weeks later the
   * conversation explains where those tickets came from.
   */
  app.post("/api/orchestrator/confirmed", async (c) => {
    const body = await c.req
      .json<{ created?: unknown; kept?: unknown; conversationId?: unknown }>()
      .catch(() => ({}) as { created?: unknown; kept?: unknown; conversationId?: unknown });

    const conversation = addressedConversation(body.conversationId);
    if (!conversation) return c.json({ error: "no such conversation" }, 404);

    const created = asCount(body.created);
    const kept = asCount(body.kept);

    const parts: string[] = [];
    if (created > 0) parts.push(`Started ${created} card${created === 1 ? "" : "s"}.`);
    if (kept > 0) parts.push(`Kept ${kept} as draft${kept === 1 ? "" : "s"}.`);
    if (parts.length === 0) parts.push("Nothing was selected; the plan was dropped.");

    db.appendMessage("assistant", parts.join(" "), "message", conversation.id);
    return c.json({ conversation: db.setPlan(null, conversation.id) });
  });

  /**
   * Empties Complete without deleting anything. It is a second, narrower write
   * beside the state machine: only done goes, and the rows stay.
   */
  app.post("/api/tickets/archive-done", (c) => {
    const archived = db.archiveDone();
    return c.json({ archived: archived.length });
  });

  app.get("/api/tickets/:id/merge", async (c) => {
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    if (ticket.state !== "review") return c.json({ error: `ticket is ${ticket.state}` }, 409);
    if (runs.isRunning(ticket.id)) return c.json({ error: "ticket has a run in progress" }, 409);
    if (!ticket.pr_url || !ticket.branch) {
      return c.json({ error: "ticket has no linked pull request and branch" }, 409);
    }
    const checkout = worktreePath(rootFor(ticket), ticket.id);
    if (!existsSync(join(checkout, ".git")))
      return c.json({ error: "ticket checkout is missing" }, 409);
    try {
      const [pr, options] = await Promise.all([
        readPullRequestSnapshot(checkout, ticket.pr_url, ghCommand),
        readMergeOptions(checkout, ticket.pr_url, ghCommand),
      ]);
      if (pr.headRefName !== ticket.branch) {
        return c.json({ error: "linked pull request does not match the ticket branch" }, 409);
      }
      const current = db.getTicket(ticket.id);
      if (
        !current ||
        current.state !== "review" ||
        runs.isRunning(ticket.id) ||
        current.branch !== ticket.branch ||
        current.pr_url !== ticket.pr_url
      ) {
        return c.json({ error: "ticket changed while merge status was loading" }, 409);
      }
      const reason = mergeBlockReason(pr);
      return c.json({
        ready: reason === null && options.methods.length > 0,
        reason:
          reason ??
          (options.methods.length === 0 ? "Repository has disabled all merge methods" : null),
        headSha: pr.headRefOid,
        mergeStateStatus: pr.mergeStateStatus,
        checksWarning:
          pr.mergeStateStatus === "BLOCKED" || pr.mergeStateStatus === "UNSTABLE"
            ? "Checks (or required reviews) are not passing"
            : null,
        methods: options.methods,
        defaultMethod: options.defaultMethod,
      });
    } catch (cause) {
      return c.json(
        { error: cause instanceof Error ? cause.message : "could not read pull request status" },
        502,
      );
    }
  });

  /**
   * Why a ticket's recorded pull request cannot be read for checks, or null when
   * it can. The same gate as the merge status: Review only, no run in progress,
   * and a checkout to read from.
   */
  function checksRefusal(ticket: Ticket): string | null {
    if (ticket.state !== "review") return `ticket is ${ticket.state}`;
    if (runs.isRunning(ticket.id)) return "ticket has a run in progress";
    if (!ticket.pr_url || !ticket.branch) return "ticket has no linked pull request and branch";
    if (!existsSync(join(worktreePath(rootFor(ticket), ticket.id), ".git")))
      return "ticket checkout is missing";
    return null;
  }

  /**
   * The checks on the ticket's pull request, once GitHub confirms it is the
   * ticket's own branch. A checks list GitHub did not return is an error, never
   * an empty list the panel could mistake for "nothing failed".
   */
  async function pullRequestChecksFor(
    ticket: Ticket,
  ): Promise<{ checks: PullRequestCheck[] } | { error: string; status: 409 | 502 }> {
    const checkout = worktreePath(rootFor(ticket), ticket.id);
    const prUrl = ticket.pr_url ?? "";
    try {
      const [pr, checks] = await Promise.all([
        readPullRequestSnapshot(checkout, prUrl, ghCommand),
        readPullRequestChecks(checkout, prUrl, ghCommand),
      ]);
      if (pr.headRefName !== ticket.branch) {
        return { error: "linked pull request does not match the ticket branch", status: 409 };
      }
      if (!checks) return { error: "could not read GitHub checks", status: 502 };
      return { checks };
    } catch (cause) {
      return {
        error: cause instanceof Error ? cause.message : "could not read pull request status",
        status: 502,
      };
    }
  }

  app.get("/api/tickets/:id/checks", async (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "checks are available from the local board only" }, 403);
    }
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    const refusal = checksRefusal(ticket);
    if (refusal) return c.json({ error: refusal }, 409);
    const result = await pullRequestChecksFor(ticket);
    if ("error" in result) return c.json({ error: result.error }, result.status);
    return c.json({ checks: result.checks });
  });

  /**
   * Starts one developer run on the ticket's own branch for one failing check.
   * It is the same start the card's comments use: the run exists first, and only
   * then does the card move to In Progress.
   */
  app.post("/api/tickets/:id/checks/fix", async (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "fixing checks is available from the local board only" }, 403);
    }
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
    const name = typeof body.name === "string" ? body.name : "";
    if (!name) return c.json({ error: "name the check to fix" }, 400);
    const refusal = checksRefusal(ticket);
    if (refusal) return c.json({ error: refusal }, 409);
    if (runs.runningCount() >= maxConcurrentRuns()) {
      return c.json({ error: "all agent slots are busy" }, 409);
    }

    const result = await pullRequestChecksFor(ticket);
    if ("error" in result) return c.json({ error: result.error }, result.status);
    const check = result.checks.find((item) => item.name === name);
    if (!check) return c.json({ error: `no check named ${name} on this pull request` }, 409);
    if (check.state !== "failing") {
      return c.json({ error: `check ${name} is ${check.state}, not failing` }, 409);
    }

    // The reads took a moment; the person may have moved the card since.
    const current = db.getTicket(ticket.id);
    if (
      !current ||
      checksRefusal(current) ||
      current.branch !== ticket.branch ||
      current.pr_url !== ticket.pr_url
    ) {
      return c.json({ error: "ticket changed while checks were loading" }, 409);
    }

    let worktree: Worktree;
    try {
      worktree = await checkoutFor(current);
    } catch {
      return c.json({ error: "the ticket checkout could not be prepared" }, 409);
    }

    let status: RunStatus;
    try {
      status = await runs.begin(current, worktree, 1, {
        prompt: buildCheckFixPrompt(current, {
          name: check.name,
          link: check.link,
          branch: worktree.branch,
        }),
        profile: "developer",
        label: `Fixing check ${check.name}`,
        // A fix is one attempt; a retry would rebuild the ticket's original brief.
        retry: false,
        source: "check",
      });
    } catch (cause) {
      return c.json({ error: cause instanceof Error ? cause.message : "the run was refused" }, 409);
    }
    if (status.phase !== "running") return c.json({ error: status.error ?? "the run failed" }, 409);

    if (current.state !== "in_progress") {
      try {
        db.transition(current.id, "in_progress");
      } catch (cause) {
        runs.cancel(current.id);
        return c.json(
          { error: cause instanceof Error ? cause.message : "the ticket could not move" },
          409,
        );
      }
    }
    return c.json({ started: check.name, run: status }, 202);
  });

  app.post("/api/tickets/:id/merge", async (c) => {
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    if (ticket.state !== "review") return c.json({ error: `ticket is ${ticket.state}` }, 409);
    if (runs.isRunning(ticket.id)) return c.json({ error: "ticket has a run in progress" }, 409);
    if (!ticket.pr_url || !ticket.branch) {
      return c.json({ error: "ticket has no linked pull request and branch" }, 409);
    }
    if (mergeInFlight.has(ticket.id))
      return c.json({ error: "a merge is already in progress" }, 409);
    const checkout = worktreePath(rootFor(ticket), ticket.id);
    if (!existsSync(join(checkout, ".git")))
      return c.json({ error: "ticket checkout is missing" }, 409);
    const body = await c.req
      .json<{ method?: unknown; headSha?: unknown }>()
      .catch(() => ({}) as { method?: unknown; headSha?: unknown });
    const method = body.method;
    const headSha = typeof body.headSha === "string" ? body.headSha : "";
    if (method !== "merge" && method !== "squash" && method !== "rebase") {
      return c.json({ error: "choose a supported merge method" }, 400);
    }
    if (!/^[a-f0-9]{7,64}$/i.test(headSha)) {
      return c.json({ error: "refresh the pull request status before merging" }, 400);
    }
    if (mergeInFlight.has(ticket.id))
      return c.json({ error: "a merge is already in progress" }, 409);
    mergeInFlight.add(ticket.id);
    try {
      const before = await readPullRequestSnapshot(checkout, ticket.pr_url, ghCommand);
      if (before.headRefName !== ticket.branch) {
        return c.json({ error: "linked pull request does not match the ticket branch" }, 409);
      }
      const current = db.getTicket(ticket.id);
      if (
        !current ||
        current.state !== "review" ||
        runs.isRunning(ticket.id) ||
        current.branch !== ticket.branch ||
        current.pr_url !== ticket.pr_url
      ) {
        return c.json({ error: "ticket changed while merge status was loading" }, 409);
      }
      const merged = await mergePullRequest(
        checkout,
        ticket.pr_url,
        method as MergeMethod,
        headSha,
        ghCommand,
        () => {
          const latest = db.getTicket(ticket.id);
          if (
            !latest ||
            latest.state !== "review" ||
            runs.isRunning(ticket.id) ||
            latest.branch !== ticket.branch ||
            latest.pr_url !== ticket.pr_url ||
            !mergeInFlight.has(ticket.id)
          ) {
            throw new Error("ticket changed before the pull request could be merged");
          }
        },
      );
      // The watcher remains the only writer of Review -> Done. It independently
      // observes GitHub's merged state before retiring the checkout and branch.
      await mergeWatcher.poll().catch(() => {});
      return c.json({ merged: true, mergedAt: merged.mergedAt, headSha: merged.headRefOid });
    } catch (cause) {
      return c.json(
        {
          error:
            cause instanceof Error ? cause.message : "GitHub could not merge this pull request",
        },
        409,
      );
    } finally {
      mergeInFlight.delete(ticket.id);
    }
  });

  app.post("/api/tickets/:id/comments/:commentId/issue", async (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "filing issues is available from the local board only" }, 403);
    }
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    const commentId = c.req.param("commentId");
    const comment = db.listComments(ticket.id).find((item) => item.id === commentId);
    if (!comment) return c.json({ error: "no such comment" }, 404);
    if (!comment.actions?.issue) {
      return c.json({ error: "this comment has no issue to file" }, 409);
    }
    if (comment.actions.issue.url) {
      return c.json({ error: "this issue is already filed", url: comment.actions.issue.url }, 409);
    }
    const body = await c.req
      .json<{ title?: unknown; body?: unknown }>()
      .catch(() => ({}) as { title?: unknown; body?: unknown });
    if (
      typeof body.title !== "string" ||
      !body.title.trim() ||
      typeof body.body !== "string" ||
      !body.body.trim()
    ) {
      return c.json({ error: "title and body are required" }, 400);
    }
    const issue = prepareIssue(body.title, body.body);
    if (!issue) return c.json({ error: "the issue has no text left to file" }, 400);
    // No await between the check and the add: a second submit sees the first.
    if (issueInFlight.has(comment.id)) {
      return c.json({ error: "this issue is already being filed" }, 409);
    }
    issueInFlight.add(comment.id);
    try {
      const filed = await createIssue({
        ghCommand: ghCommand ?? "gh",
        title: issue.title,
        body: issue.body,
      });
      const updated = db.setCommentIssueUrl(comment.id, filed.url);
      return c.json({ url: filed.url, comment: updated });
    } catch (cause) {
      return c.json(
        { error: cause instanceof Error ? cause.message : "GitHub could not create the issue" },
        409,
      );
    } finally {
      issueInFlight.delete(comment.id);
    }
  });

  /**
   * The person takes the ticket into their own terminal agent. The card moves
   * to `handed_off` before the run stops, so nothing that watches the run's
   * end mistakes it for a run to restart. The token in the returned command is
   * shown once; the database keeps only its hash.
   */
  /**
   * Where the ticket's checkout is, as a `cd` the person can paste into their own
   * terminal to test what the agent built. Read-only: no run, state or worktree
   * changes. Local only, the same as the checks it sits beside.
   */
  app.get("/api/tickets/:id/worktree", (c) => {
    if (c.get("principal").kind !== "local") {
      return c.json({ error: "the worktree is available from the local board only" }, 403);
    }
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    const path = worktreePath(rootFor(ticket), ticket.id);
    if (!existsSync(join(path, ".git")))
      return c.json({ error: "ticket checkout is missing" }, 409);
    return c.json({ path, branch: ticket.branch ?? null, command: `cd ${shellQuote(path)}` });
  });

  app.post("/api/tickets/:id/handoff", async (c) => {
    const id = c.req.param("id");
    const ticket = db.getTicket(id);
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    if (!canTransition(ticket.state, "handed_off")) {
      return c.json({ error: describeRefusal(ticket.state, "handed_off") }, 409);
    }
    const latest = db.latestAgentRun(id);
    const handoffWith = handoffHarness(latest?.harness || effectiveHarness());
    if (!handoffWith) {
      return c.json(
        {
          error:
            "only Claude Code, Codex and OpenCode sessions can be taken over in a terminal; this ticket runs on another harness",
        },
        409,
      );
    }
    const session =
      latest && handoffHarness(latest.harness) === handoffWith ? (latest.session_id ?? null) : null;
    const worktree = await checkoutFor(ticket);
    const handoffToken = randomBytes(24).toString("hex");
    const moved = db.handOff(id, { harness: handoffWith, session, token: handoffToken });
    await stopRun(id, "cancel");
    const command = handoffCommand({
      harness: handoffWith,
      session,
      worktree: worktree.path,
      ticketId: id,
      boardUrl: `http://127.0.0.1:${port}`,
      token: handoffToken,
      agentPath,
      brief: handoffBrief(ticket, session !== null),
    });
    return c.json({
      ticket: moved,
      harness: handoffWith,
      session,
      worktree: worktree.path,
      command,
    });
  });

  app.post("/api/tickets/:id/transition", async (c) => {
    const body = await c.req
      .json<Record<string, unknown>>()
      .catch(() => ({}) as Record<string, unknown>);
    const to = body.to;
    if (typeof to !== "string") return c.json({ error: "to is required" }, 400);

    const id = c.req.param("id");

    // A ticket works inside its own worktree, so a start gets one before the
    // state moves. The refusal is checked first on purpose: a start that is
    // going to be rejected must not leave a branch and a checkout behind.
    let worktree: Worktree | null = null;
    if (to === "in_progress") {
      const current = db.getTicket(id);
      if (!current) return c.json({ error: "no such ticket" }, 404);
      // A person starting a waiting card by hand overrides the wait.
      const overriding =
        current.state === "todo" && Boolean(current.depends_on?.length) && checkSpec(current).ok;
      if (!overriding && !canTransition(current.state, "in_progress")) {
        throw new TransitionError(
          current.state,
          "in_progress",
          describeRefusal(current.state, "in_progress"),
        );
      }
      if (runs.isRunning(id)) throw new RunAlreadyActiveError(id);
      if (runs.runningCount() >= maxConcurrentRuns()) {
        return c.json({ error: "all agent slots are busy; queue the ticket instead" }, 409);
      }
      worktree = await checkoutFor(current);
      // No await until the move below, so the allocator cannot take it between.
      if (overriding && db.getTicket(id)?.state === "todo") {
        db.transition(id, "queued", { profile: current.profile ?? "developer" });
      }
    }

    const before = db.getTicket(id);
    const moved = db.transition(id, to as State, {
      blocker_kind: (body.blocker_kind as never) ?? null,
      blocker_reason: (body.blocker_reason as never) ?? null,
      blocker_unblock: (body.blocker_unblock as never) ?? null,
      // A waiting card queued by hand has not been given its developer yet.
      ...(to === "queued" && before?.depends_on?.length
        ? { profile: before.profile ?? "developer" }
        : {}),
    });

    // Cancel is a board action, so it also stops the process behind it. Review
    // and blocked mean the agent has said what happened, so its process stops
    // too; those endings keep the checkout. Done and a delete are endings that
    // retire it: the ticket's claim on disk and on origin goes with the card.
    if (to === "cancelled") runs.cancel(id);
    else if (to === "review" || to === "blocked") runs.settle(id);
    if (to === "done") {
      await stopRun(id, "settle");
      const checkoutRoot = retireRootFor(moved);
      if (checkoutRoot) await retireWorktree(checkoutRoot, id, moved.branch);
    }
    const run = to === "in_progress" && worktree ? await runs.begin(moved, worktree) : null;
    if (to === "cancelled" || to === "done") noteStuckDependencies();
    if (to === "queued") await scheduleTickets();
    return c.json({ ticket: db.getTicket(id) ?? moved, worktree, run });
  });

  // Static app. index.html is served without the token: a page navigation
  // can't carry a header, and the app strips `?t=` from the URL on first load,
  // so gating the document turns every reload into a 401 wall. The document
  // holds no data; every /api/* call below still requires the token.
  if (webRoot) {
    app.get("/", async (c) => {
      const html = await readFile(join(webRoot, "index.html"), "utf8");
      return c.html(html);
    });

    app.get("/assets/*", async (c) => {
      const path = c.req.path.replace(/^\/+/, "");
      const file = await readFileSafe(join(webRoot, path));
      if (!file) return c.notFound();
      return c.body(file.body, 200, { "content-type": file.type });
    });

    // The manifest and icon set are part of the built document. The Mac is
    // plain http, so it never registers sw.js, but serving the file keeps the
    // build-inspection path honest and avoids a 404 from a stray tab.
    for (const path of ["/manifest.webmanifest", "/sw.js", "/icons/*"]) {
      app.get(path, async (c) => {
        const file = await readFileSafe(join(webRoot, c.req.path.replace(/^\/+/, "")));
        if (!file) return c.notFound();
        return c.body(file.body, 200, { "content-type": file.type });
      });
    }
  }

  return app;
}

const TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  woff2: "font/woff2",
  webmanifest: "application/manifest+json",
};

async function readFileSafe(path: string): Promise<{ body: ArrayBuffer; type: string } | null> {
  // Reject traversal before touching the disk.
  if (path.includes("..")) return null;
  try {
    const buffer = await readFile(path);
    const ext = path.split(".").pop() ?? "";
    const bytes = new Uint8Array(buffer);
    return { body: bytes.buffer as ArrayBuffer, type: TYPES[ext] ?? "application/octet-stream" };
  } catch {
    return null;
  }
}
