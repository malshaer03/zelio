import { execFile } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { absoluteAttachments } from "../attachments.js";
import type { AgentRunRecord, Ticket, ZelioDb } from "../db/db.js";
import {
  actionDetail,
  actionPath,
  checkActions,
  closeActions,
  finishAction,
  MAX_ACTION_OUTPUT,
  startAction,
} from "./actions.js";
import { bashGuardBlockedReader } from "./bash-guard.js";
import {
  captureRunFacts,
  captureWorktree,
  commitAttempt,
  worktreeHead,
  worktreeTree,
  type RunFacts,
} from "./diff.js";
import {
  buildTicketPrompt,
  CODING_AGENT_PROMPT,
  commandTimingsSection,
  RESUME_PROMPT,
  VERIFIED_CODING_AGENT_PROMPT,
  VERIFIED_RESUME_PROMPT,
  withExtraInstructions,
} from "./prompt.js";
import { readRepoInstructions } from "../repo/instructions.js";
import { buildDeveloperContextPack } from "./context.js";
import type { HarnessDefaults } from "./harness-runtime.js";
import { modelFitsHarness } from "./harnesses.js";
import type { ThinkingLevel } from "./thinking.js";
import { profileFor } from "./profiles.js";
import { chosenSkills, readSkills, skillStoreOf, type SkillStore } from "./skills.js";
import { commentActionsFor, wasteSignalDetails, type RetroReviewer } from "./retro.js";
import type {
  AgentAction,
  AgentRun,
  AgentRuntime,
  DeveloperExecutionPhase,
  RunStatus,
  VerificationOutcome,
} from "./types.js";
import { phaseForTool } from "./phases.js";
import {
  buildRunSystemPrompt,
  emptyWorkflow,
  hasWorkflow,
  workflowSummary,
  type StageWorkflow,
  type WorkflowStage,
} from "./workflow.js";
import type { Worktree } from "./worktree.js";
import { evidenceRevision } from "./evidence.js";
import { resultComment, type RunResult, type CommandEvidence } from "./result.js";
import { stripWorktreeCd } from "./actions.js";
import { pipedEvidence, unpipedCommand } from "./piped-check.js";
import {
  commitTicketWork,
  failureReport,
  hasTicketChanges,
  publishBranch,
  runChecks,
  ticketDiff,
  ticketDiffWithBase,
  worktreeFingerprint,
  type PublishResult,
  type VerifyCheck,
} from "./finish.js";
import type { LeadConsultant, LeadDecision, LeadInput, LeadTrigger } from "./lead.js";
import {
  MAX_WATCHDOG_CHECKS,
  MAX_WATCHDOG_STEERS,
  STEER_HEADING,
  WATCHDOG_BACKSTOP_MS,
  WATCHDOG_COOLDOWN_TICKS,
  WATCHDOG_TICK_MS,
  callLines,
  lookLabel,
  watchdogSignals,
  watchdogSummary,
  type WatchdogConsultant,
  type WatchdogDecision,
  type WatchdogLook,
} from "./watchdog.js";
import { MAX_AUTO_REVIEWS, type ReviewConsultant } from "./auto-review.js";
import { isTestPath, redCheck, ticketChanges } from "./red-check.js";
import {
  MAX_TEST_REVIEWS,
  TEST_REVIEW_CHANGES_PROMPT,
  TEST_REVIEW_HEADING,
  TESTS_FIRST_PROMPT,
  TESTS_MISSING_PROMPT,
  TESTS_PASS_ALREADY_PROMPT,
  approvalComment,
  approvedTests,
  implementPrompt,
  testsChangedPrompt,
  testsDiff,
  testsOnlyPrompt,
  weakenedTests,
} from "./tests-first.js";

const execFileAsync = promisify(execFile);

/** How a review that sent the work back starts its board comment; the count reads it. */
export const REVIEW_CHANGES_HEADING = "Automatic review: changes needed before Review.";

/** Sent to the developer with the reviewer's findings, the way a failed check's output is. */
export const REVIEW_CHANGES_PROMPT = `The board's checks pass, but the automatic review found that the work does not yet give the person what they asked for. The checks are the minimum; done means the person gets what they asked for.

Before changing code, reproduce each finding against the ticket's own diff. The board names the commit it reviewed when it knows it; the branch can also carry commits that were already on main before this ticket started, and those are not this ticket's work to revert. If a finding describes files this run did not change, say so with the diff you checked and leave them alone.

Read the findings below, open the ticket's screenshots if it has any, make the rest of the change, and end your turn when it is done. Do not argue with a finding by restating the acceptance: if a finding is wrong, say why in your reply and change nothing for it.`;

/** The line that names the commit a review's findings were read from. */
function reviewBaseNote(base: string | null): string {
  return base
    ? `\n\nReviewed against ${base}: \`git diff ${base}...HEAD\` shows only this ticket's change.`
    : "";
}

/** A review comment's findings, without the diff-base note the board appends. */
function reviewFindings(text: string): string {
  return text
    .slice(REVIEW_CHANGES_HEADING.length)
    .replace(
      /\n\nReviewed against [0-9a-f]+: `git diff [0-9a-f]+\.\.\.HEAD` shows only this ticket's change\.$/,
      "",
    )
    .trim();
}

/** Sent when the ticket's checks also pass on the code before the change; the test files it copied are named after it. */
export const RED_CHECK_PROMPT =
  "The board's checks pass, but they also pass on the code before your change, with your test changes copied in. So they do not test what the ticket asks for. Add or extend tests that fail without your change and pass with it, one for each acceptance criterion including its failure case, then end your turn. Do not weaken or delete existing assertions. If the ticket is a refactor that must not change behaviour, say so in your reply and end your turn without new tests.";

/** Sent when a run that was asked for a change ends without changing the worktree. */
export const IDLE_RUN_PROMPT =
  "Your turn ended without changing anything in the worktree since this run started. The ticket's earlier work is still there, but you were asked for a change: make it now, run the checks it needs, and end your turn when it is done. If what you were asked was only a question that needs no change, say so in your reply and end your turn again.";

/** Said on the ticket when the tests still pass without the change after the one send-back. */
export const RED_CHECK_STILL_PASSES =
  "The ticket's checks still pass on the code before the change, so they do not prove it. That is expected for a refactor; otherwise, check the tests in review.";

/** Whether this run's latest completed command proves a check on the current tree. */
export function developerCheckPassed(
  command: string,
  evidence: readonly CommandEvidence[],
  inFlightCommands: readonly string[],
  currentRevision: string | null,
): boolean {
  const normalized = stripWorktreeCd(command);
  if (inFlightCommands.includes(normalized) || !currentRevision) return false;
  const latest = evidence.findLast((item) => item.command === normalized);
  return latest?.outcome === "passed" && latest.revision === currentRevision;
}

/** Two consecutive failures of the same Verify command on known identical work. */
export function repeatedVerifyFailure(
  verify: readonly VerifyCheck[],
  evidence: readonly CommandEvidence[],
): CommandEvidence | undefined {
  const commands = new Set(verify.map((check) => stripWorktreeCd(check.command)));
  for (const command of commands) {
    const matching = evidence.filter((item) => item.command === command);
    const last = matching.at(-1);
    const previous = matching.at(-2);
    if (
      last?.outcome === "failed" &&
      previous?.outcome === "failed" &&
      last.revision !== null &&
      last.revision === previous.revision
    )
      return last;
  }
  return undefined;
}

export class RunAlreadyActiveError extends Error {
  constructor(ticketId: string) {
    super(`${ticketId} is already running`);
    this.name = "RunAlreadyActiveError";
  }
}

/**
 * A run is not always the ticket's original brief. A comment can ask the
 * developer for a change or ask the reviewer to look, in the same worktree but
 * with a different prompt and profile.
 */
export interface RunJob {
  prompt: string;
  profile: string;
  systemPrompt?: string;
  label?: string;
  /** A comment run should not silently retry with the ticket's original brief. */
  retry?: boolean;
  /** Pin a resumed run to the harness that owns its stored session. */
  command?: string;
  /**
   * The model and thinking this job runs with, ahead of the card and the
   * profile. A reviewer run carries the planner's setup here.
   */
  model?: string;
  thinking?: ThinkingLevel;
  /** The original task retained while `prompt` is a short continuation instruction. */
  originalPrompt?: string;
  /** A ticket retry rebuilds its prompt; a comment retry keeps the same ask. */
  source?: "ticket" | "comment" | "conflict" | "check";
  /**
   * A run outside In Progress — a conflict resolution started from Review —
   * takes no stage workflow, because that workflow was written for the ticket's
   * own implementation, not for this repair.
   */
  outsideStage?: boolean;
  /**
   * Which column's standing instructions this run reads. Defaults to In
   * Progress; a reviewer run names Review, so the person's review habits reach
   * the reviewer without borrowing the developer's checks.
   */
  stage?: WorkflowStage;
  /**
   * The harness session to reopen. Present only on a resume: the job then
   * continues a conversation instead of starting one, and its prompt is the
   * continuation, not the ticket brief.
   */
  sessionId?: string;
  /** How many times this attempt has already been resumed, carried forward. */
  resumes?: number;
  /** Observations from the interrupted session, still subject to worktree validation. */
  resumeEvidence?: CommandEvidence[];
  sourceCommentId?: string;
  /**
   * The run was asked for a change: a person's send-back or the lead's
   * guidance. Only such a run is sent back for ending without editing; a
   * retry, a resume, or a restart after the lead fixed the ticket may find the
   * work already done.
   */
  expectsChange?: boolean;
}

type LeadRequest = NonNullable<ActiveRun["leadRequest"]>;

/** The model a run would use and where it came from, so a refusal says where to fix it. */
interface ModelRequest {
  model: string;
  from: "planner" | "card" | "agent" | "default";
}

/** The watchdog's view of one live developer run. */
interface WatchdogRunState {
  tick: number;
  /** True while a tick is in flight; a tick that finds one running does nothing. */
  busy: boolean;
  checks: number;
  steers: number;
  /** The first tick after a steer's cooldown. */
  quietUntil: number;
  lastCheckAt: number;
  lastSeq: number;
  /** Most recent repeated Verify failure already brought to a watchdog look. */
  repeatFailureId?: string;
  edited: boolean;
  fingerprint: string | null;
  unchangedTicks: number;
  offPlan: Set<string>;
  /** Every model look, for the run trace while it goes and the summary when it ends. */
  looks: WatchdogLook[];
}

/** The watchdog the board runs over live developer runs, and how often it looks. */
export interface WatchdogOptions {
  consult: WatchdogConsultant;
  tickMs?: number;
  backstopMs?: number;
}

interface ActiveRun {
  run: AgentRun;
  job: RunJob;
  /** The harness this run actually launched, for the retro gate. */
  command: string;
  status: RunStatus;
  statusToken: string;
  /** Captured at start so later preference edits apply only to the next run. */
  testsFirstEnabled: boolean;
  startHead: string | null;
  cancelled: boolean;
  settled: boolean;
  continuations: number;
  emittedCommits: Set<string>;
  emittedPrUrl: string | null;
  factsPoll?: Promise<void>;
  output: string[];
  partial: string;
  outputTimer?: NodeJS.Timeout;
  /** The bounded trace of tool calls, already shaped for the board. */
  actions: AgentAction[];
  /** The tail of the call that is running, kept only to explain a failure. */
  toolCalls: Map<
    string,
    {
      output: string;
      command?: string;
      /** What the call was, kept until it ends so the full history can record it. */
      tool: string;
      detail: string;
      path: string | null;
      startedAt: number;
    }
  >;
  commandEvidence: CommandEvidence[];
  /** Commands observed from this developer process, never the board's later checks. */
  developerCommandEvidence: CommandEvidence[];
  /** Set while the event loop hashes the worktree for a finished command's evidence. */
  evidencePending?: Promise<string | null>;
  /** The In Progress workflow checks, run by the board after the ticket's own verify commands. */
  checks: VerifyCheck[];
  /** Failed verification rounds so far; the board stops asking after MAX_VERIFY_ROUNDS. */
  verifyRounds: number;
  /** Developer check handoffs have their own retry budget, separate from board checks. */
  handoffRounds: number;
  /** The check the last failed round stopped on, and the work it stopped on. */
  lastFailure?: { check: string; fingerprint: string | null };
  /** Whether the ticket is verified, so the repeat nudge applies to this run. */
  verified: boolean;
  /** The last tool call and how many times in a row the developer made it. */
  repeat: { key: string; count: number };
  /** Set once the repeat nudge was sent; it goes out at most once per run. */
  nudged: boolean;
  /**
   * Set once the run was sent back because its tests pass without the change.
   * A second time it goes on with a note: a refactor's tests are meant to pass
   * both ways, and the board cannot tell one from a weak test.
   */
  redSentBack: boolean;
  /**
   * The worktree's tree hash just before the harness started, so the gate can
   * tell a run that changed nothing from one whose ticket already had work.
   * Null when it cannot be read, which never counts as unchanged.
   */
  startTree: string | null;
  /** Set once the run was sent back for ending without changing anything. */
  idleSentBack: boolean;
  /**
   * Where a tests-first run is: writing only the tests, or implementing against
   * tests the board approved. Null for a run that is not tests first.
   */
  testsPhase: "tests" | "implement" | null;
  /** The approved tests this run must not weaken, while it implements. */
  approved: { sha: string; files: string[] } | null;
  /** Set when the run ends with the lead to consult instead of a block or an escalation. */
  leadRequest?: { trigger: LeadTrigger; reason: string; failure: string };
  /** Present only on a developer run the watchdog may steer. */
  watchdog?: WatchdogRunState;
  /** True while the board's completion gate is running for this run. */
  gating: boolean;
  /** Aborts the gate's running checks when the person cancels the run. */
  gateAbort: AbortController;
  worktreePath: string;
  verification?: VerificationOutcome;
  /** Null until the harness reports usage; zeros are a real report, and a
   * reported cost of null means the harness priced nothing. */
  tokens: { input: number; output: number; cost: number | null } | null;
  executionPhase?: DeveloperExecutionPhase;
  /** Set while the current total is waiting to be published. */
  tokenTimer?: NodeJS.Timeout;
}

const FACTS_POLL_MS = 3_000;
/**
 * How often a live token total reaches the board and the stored row. The
 * harness reports after every assistant message, which can be far more often
 * than a person reads; seven seconds keeps the number moving without turning
 * the event stream into a token counter.
 */
const TOKEN_PUBLISH_MS = 7_000;
const OUTPUT_LINES = 12;
const TAIL_LINES = 3;
const OUTPUT_DELAY_MS = 250;

const outputLine = (value: string): string => {
  const text = value.trim();
  // A minified or single-line dump is only interesting where it ended.
  return text.length > 400 ? `…${text.slice(-399)}` : text;
};

const tail = (value: string): string =>
  value.trim().split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 500);

/**
 * How many times one attempt may be resumed before the board stops trying.
 * A resume is cheap and loses nothing, but a machine that sleeps every few
 * minutes would otherwise keep the same run alive forever: after this many, the
 * ticket falls back to the ordinary attempt budget and then to the person.
 */
export const MAX_RESUMES = 3;

/** Idle developer turns may continue, but never beyond the attempt's deadline or this cap. */
export const MAX_TURN_CONTINUATIONS = 2;

/** Failed verification rounds before the board stops sending the run back and blocks the ticket. */
export const MAX_VERIFY_ROUNDS = 3;

/** Identical tool calls in a row, on a verified run, before the developer is told to change course. */
export const REPEAT_NUDGE_AT = 4;

/** Sent in-session once per run when the developer repeats the same tool call. */
export const REPEAT_NUDGE =
  "You have made the same tool call four times in a row. Change your approach, or end your turn if the work is done or blocked.";

/** JSON with sorted keys, so the same arguments always compare equal. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`);
    return `{${fields.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Lead consultations per verified ticket before the person is asked directly. */
export const MAX_LEAD_CONSULTS = 2;

type GateOutcome =
  | { kind: "skip" }
  | { kind: "completed" }
  | { kind: "escalated" }
  | { kind: "continue"; prompt: string; summary: string; label?: string };

const CONTINUATION_PROMPT = `Your last turn ended without an accepted ticket status. This is the same run, session, worktree, and branch. Continue the original ticket and its acceptance criteria from the work already done; do not restart inspection or repeat passing checks on unchanged code.

A summary, partial commit, or pull request is not completion. Finish the remaining implementation and required verification, then use report_result with the required evidence, limitations, and any previously agreed later assurance gates. Do not stop because work remains or ask to split the ticket; the planner owns decomposition. Report Blocked only for a concrete obstacle preventing further safe progress that requires an external resource, human decision, or resolution of a safety/explicit-constraint conflict. Name that obstacle and the specific unblock condition. Never claim Review for incomplete or unverified acceptance.`;

const VERIFY_FAILED_PROMPT = `The board ran this ticket's checks after your turn and at least one failed. This is the same session and worktree. Read the output below, fix the cause, and end your turn again; the board will re-run the checks. Do not commit, push, or report a status yourself.`;

const NO_CHANGES_PROMPT = `Your turn ended, but this worktree has no changes for the ticket yet. Implement the ticket so its Verify commands pass, then end your turn. Do not commit, push, or report a status yourself.`;

const COMMIT_TYPES = new Set([
  "feat",
  "fix",
  "chore",
  "docs",
  "refactor",
  "test",
  "perf",
  "style",
  "build",
  "ci",
]);

/** A conventional subject from the ticket title, typed by the branch prefix when it names one. */
function commitMessage(title: string, branch: string): string {
  const prefix = branch.includes("/") ? branch.slice(0, branch.indexOf("/")) : "";
  const type = COMMIT_TYPES.has(prefix) ? prefix : "feat";
  return `${type}: ${title.trim().replace(/^./, (letter) => letter.toLowerCase())}`;
}

async function currentBranch(cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, "branch", "--show-current"], {
    timeout: 15_000,
  }).catch(() => ({ stdout: "" }));
  return String(stdout).trim();
}

const seconds = (ms: number): string => (ms / 1000).toFixed(1);

/** " (reason)" for a review that said why it had no answer; nothing for an older consultant's null. */
const unusableReason = (verdict: { reason: string } | null): string =>
  verdict ? ` (${verdict.reason})` : "";

/**
 * How many times one ticket may be tried, and when the board stops trying.
 * The numbers are a product decision: a ticket that runs out of room twice will
 * do it a third time, and a provider that is down fails every ticket the same
 * way. Retrying past either point buys nothing and costs real money.
 */
export interface RetryPolicy {
  /** Attempts per ticket, including the first. */
  maxAttempts: number;
  /** Stalls across the board that close the breaker. */
  breakerStalls: number;
  /** How far back the breaker looks. */
  breakerWindowMs: number;
}

const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 2,
  breakerStalls: 3,
  breakerWindowMs: 10 * 60_000,
};

/**
 * Why a run that ended without moving its ticket is worth saying out loud. The
 * exit code is evidence about the process; the silence is the point.
 */
const stallReason = (exitCode: number | null): string =>
  exitCode === null || exitCode === 0
    ? "the agent finished without reporting a status"
    : `the agent exited with code ${exitCode} without reporting a status`;

/**
 * Owns the in-flight ticket processes and their live status. It does not move
 * tickets: a finished run leaves the card where it is until the agent says what
 * happened through the status contract.
 */
export class RunManager {
  private readonly active = new Map<string, ActiveRun>();
  private readonly statuses = new Map<string, RunStatus>();
  /**
   * Callers waiting for the ticket's current run to end. A conflict resolution
   * is started from a background pass that has to reconcile its own outcome, so
   * it needs the run's ending and the trace the run left behind.
   */
  private readonly settleWaiters = new Map<string, Set<(status: RunStatus) => void>>();
  /** Stall timestamps, oldest first, for the breaker. */
  private readonly stalls: number[] = [];
  private readonly retry: RetryPolicy;

  constructor(
    private readonly db: ZelioDb,
    private readonly runtime: AgentRuntime,
    private readonly onStatus: (status: RunStatus) => void,
    private readonly statusBaseUrl: string,
    private readonly agentPath?: string,
    private readonly ghCommand = "gh",
    private readonly factsPollMs = FACTS_POLL_MS,
    retry: Partial<RetryPolicy> = {},
    private readonly tokenPublishMs = TOKEN_PUBLISH_MS,
    /** The checkout the board runs in, so a screenshot path resolves from a worktree. */
    private readonly repoRoot = process.cwd(),
    /**
     * A separate manager pass that reads a finished run's evidence. Optional:
     * tests and a board without a harness must not spawn one.
     */
    private readonly retro?: RetroReviewer,
    private readonly defaults: () => HarnessDefaults = () => ({ harness: "pi", model: "" }),
    /** The stronger model a stuck verified ticket is sent to before the person. */
    private readonly lead?: LeadConsultant,
    /**
     * The checkout root a ticket works in. Absent means every ticket works in
     * `repoRoot`; a card for an added repository has its own root.
     */
    private readonly rootFor?: (ticket: Ticket) => string,
    /**
     * The read-only reviewer asked, once a verified ticket's checks pass,
     * whether the work gives the person what they asked for. Absent, the board
     * publishes on passing checks alone.
     */
    private readonly reviewer?: ReviewConsultant,
    /**
     * Once a verified ticket's checks pass, they must also fail on the code
     * before the change, with only the developer's test files copied in.
     * Off, the board trusts the checks as written.
     */
    private readonly redCheckEnabled = false,
    /**
     * A verified ticket's first runs write only the tests, which must fail and
     * pass a test review before the developer implements against them.
     */
    private readonly testsFirstEnabled: () => boolean = () => false,
    /**
     * Where the skills a ticket chose are read from. Absent, the board's own
     * database once it keeps skills, and no skills until then.
     */
    private readonly skills: SkillStore | null = skillStoreOf(db),
    /**
     * The models a harness lists. A card's model is kept only if the harness
     * that runs it lists it; a list that cannot be read is empty, so the card
     * runs on the default model instead of an unknown one.
     */
    private readonly listModels: (command: string) => Promise<string[]> = async () => [],
    /**
     * Looks over a live developer run and may steer it or stop it for the lead.
     * Absent, a run is only looked at once it has stopped.
     */
    private readonly watchdog?: WatchdogOptions,
    /**
     * Read when a developer run starts. On, the run uses the model the planner
     * chose for its ticket; off, it uses the developer agent's own model.
     */
    private readonly plannerChoiceEnabled: () => boolean = () => false,
  ) {
    this.retry = { ...DEFAULT_RETRY, ...retry };
  }

  /** Where the harness keeps session files: with the board's own state. */
  private get sessionDir(): string {
    return join(this.repoRoot, ".zelio", "sessions");
  }

  isRunning(ticketId: string): boolean {
    return this.active.has(ticketId);
  }

  /**
   * Resolves when the ticket's current run has ended, with the status it ended
   * on. Registered immediately after `start`, so the waiter can never miss the
   * run it is about. A retry carries the waiter onto the next attempt, because
   * that is still the same ticket settling.
   */
  whenSettled(ticketId: string): Promise<RunStatus> {
    return new Promise<RunStatus>((resolve) => {
      const waiters = this.settleWaiters.get(ticketId) ?? new Set<(status: RunStatus) => void>();
      waiters.add(resolve);
      this.settleWaiters.set(ticketId, waiters);
    });
  }

  private wakeSettleWaiters(ticketId: string, status: RunStatus): void {
    const waiters = this.settleWaiters.get(ticketId);
    if (!waiters) return;
    this.settleWaiters.delete(ticketId);
    for (const waiter of waiters) waiter(status);
  }

  runningCount(): number {
    return this.active.size;
  }

  /** Every run this server knows about, active or just finished. */
  listStatuses(): RunStatus[] {
    return [...this.statuses.values()];
  }

  /**
   * A restart empties the in-memory run map, so a ticket that was mid-run comes
   * back claiming `in_progress` with no process behind it. A run the restart
   * killed is put back to work as the next attempt in the same worktree: a
   * restart is not a decision to stop, and the work already on the branch is
   * the input to the next attempt. Every other quiet ending is adopted: the
   * process is gone, so the only honest thing left to say is that it never
   * reported, and the ticket itself is not moved — a stall is the person's call.
   */
  async reconcileOrphans(
    worktreeFor?: (ticketId: string) => Promise<Worktree>,
  ): Promise<RunStatus[]> {
    const adopted: RunStatus[] = [];
    const restarted =
      "the server restarted while this ticket was running; the run never reported a status";
    const orphaned = "nothing is running on this ticket; no run reported a status";

    for (const ticket of this.db.listTickets()) {
      if (ticket.state !== "in_progress" || this.active.has(ticket.id)) continue;

      const latest = this.db.latestAgentRun(ticket.id);
      if (latest?.state === "running" && worktreeFor) {
        // Ticket order is the board's order, and one resume per ticket is the
        // point: starting them in parallel would race the worktree creation.
        // oxlint-disable-next-line no-await-in-loop
        const resumed = await this.resumeInterrupted(ticket, latest, worktreeFor);
        if (resumed) {
          adopted.push(resumed);
          continue;
        }
      }

      // A failure already has a record that explains itself, so only the two
      // quiet endings are rewritten: a run the restart killed, and a run that
      // ended without reporting.
      const error = latest ? restarted : orphaned;
      const quiet = !latest || latest.state === "running" || latest.state === "completed";
      const record = latest && quiet ? (this.db.markRunStalled(latest.id, error) ?? latest) : null;
      const failed = latest?.state === "failed";
      const startedAt = latest ? Date.parse(latest.started_at) : Number.NaN;
      const endedAt = latest?.ended_at ? Date.parse(latest.ended_at) : startedAt;
      const status: RunStatus = {
        ticketId: ticket.id,
        runId: latest?.id ?? "",
        label: failed ? "Run failed" : "No status reported",
        tool: null,
        startedAt: Number.isNaN(startedAt) ? Date.now() : startedAt,
        endedAt: Number.isNaN(endedAt) ? undefined : endedAt,
        phase: failed ? "failed" : "stalled",
        attempt: latest?.attempt ?? 1,
        attempts: this.retry.maxAttempts,
        tail: [],
        error: failed ? (latest?.error ?? error) : (record?.error ?? error),
        ...(latest?.workflow && latest.workflow_stage
          ? { workflow: workflowSummary(latest.workflow_stage, latest.workflow) }
          : {}),
      };
      this.statuses.set(ticket.id, status);
      adopted.push(status);
    }

    return adopted;
  }

  /**
   * The run the restart killed still says `running`, so it is closed as a stall
   * before anything else: history never shows two live runs for one ticket.
   *
   * What happens next depends on whether the run left a session. With one, the
   * same attempt is resumed: the agent keeps its conversation, so a restart
   * costs the interruption and not the work, and the card does not spend an
   * attempt on a lid closing. Without one - a row from before sessions, or an
   * attempt that has used its resumes - the ticket falls back to the next cold
   * attempt in the same worktree, which is what every restart used to do.
   * Attempts are never extended by a restart, and a worktree that cannot be
   * prepared leaves the ticket where it is with a comment saying why.
   */
  private async resumeInterrupted(
    ticket: Ticket,
    latest: AgentRunRecord,
    worktreeFor: (ticketId: string) => Promise<Worktree>,
  ): Promise<RunStatus | null> {
    const restarted =
      "the server restarted while this ticket was running; the run never reported a status";
    this.db.markRunStalled(latest.id, restarted);

    const resumes = latest.resume_count;
    const resumable = Boolean(latest.session_id) && resumes < MAX_RESUMES;

    if (!resumable && latest.attempt >= this.retry.maxAttempts) {
      // The budget is spent and this run has nothing left to resume. A restart
      // cannot authorize an attempt the policy does not allow, so the card asks
      // the person instead. Checked before the worktree: a card that is only
      // going to be escalated must not pay for a checkout first.
      this.escalate(ticket.id, latest.attempt);
      return null;
    }

    let worktree: Worktree;
    try {
      worktree = await worktreeFor(ticket.id);
    } catch (cause) {
      this.db.addComment({
        ticket_id: ticket.id,
        type: "system",
        author: "zelio",
        text: `The server restarted while attempt ${latest.attempt} of ${this.retry.maxAttempts} was running, but the ticket could not be resumed: ${
          cause instanceof Error ? cause.message : "the worktree could not be prepared"
        }. Nothing is running on it, so start it again once the worktree can be prepared.`,
      });
      return null;
    }

    const current = this.db.getTicket(ticket.id);
    if (!current || current.state !== "in_progress" || this.active.has(ticket.id)) return null;

    if (resumable) {
      this.db.addComment({
        ticket_id: ticket.id,
        type: "system",
        author: "zelio",
        text: `Attempt ${latest.attempt} of ${this.retry.maxAttempts} was interrupted by a server restart. Resuming it from its last turn.`,
      });
      try {
        await this.begin(ticket, worktree, latest.attempt, {
          prompt: (ticket.verify ?? []).length > 0 ? VERIFIED_RESUME_PROMPT : RESUME_PROMPT,
          profile: latest.profile ?? ticket.profile ?? "developer",
          label: "Resumed",
          retry: true,
          sessionId: latest.session_id ?? undefined,
          resumes: resumes + 1,
          resumeEvidence: latest.command_evidence,
          source: latest.job_source,
          command: latest.harness ?? undefined,
          systemPrompt: latest.job_system_prompt ?? undefined,
          originalPrompt: latest.job_prompt ?? undefined,
        });
        return this.statuses.get(ticket.id) ?? null;
      } catch {
        // The slot went somewhere else in the meantime; the stall badge stands.
        return null;
      }
    }

    const started = await this.retryNow(
      ticket.id,
      worktree,
      latest.attempt,
      latest.job_source === "ticket"
        ? undefined
        : {
            prompt:
              latest.job_prompt ??
              ((ticket.verify ?? []).length > 0 ? VERIFIED_RESUME_PROMPT : RESUME_PROMPT),
            profile: latest.profile ?? ticket.profile ?? "developer",
            systemPrompt: latest.job_system_prompt ?? undefined,
            source: latest.job_source,
            command: latest.harness ?? undefined,
            originalPrompt: latest.job_prompt ?? undefined,
            retry: true,
          },
      {
        comment: `Attempt ${latest.attempt} of ${this.retry.maxAttempts} was interrupted by a server restart. Retrying in the same worktree.`,
        wip: `wip: attempt ${latest.attempt} was interrupted by a restart`,
      },
    );
    return started ? (this.statuses.get(ticket.id) ?? null) : null;
  }

  /**
   * Starts a run once the model it will use is checked against the harness's
   * list. A model the harness does not list never reaches the harness: the
   * ticket blocks with the reason instead. Only a run with a model needs the
   * list; every other run starts at once with `start`.
   */
  async begin(ticket: Ticket, worktree: Worktree, attempt = 1, job?: RunJob): Promise<RunStatus> {
    const profileName = job?.profile ?? ticket.profile ?? "developer";
    const profile = this.db.getProfile(profileName) ?? profileFor(profileName);
    const defaults = this.defaults();
    const profileHarness = profile.harness.trim() || defaults.harness;
    const command =
      job?.command?.trim() ||
      (profileName === "developer" ? ticket.developer_harness?.trim() : "") ||
      (this.plannerChoiceEnabled() && profileName === "developer" && ticket.planner_harness?.trim()
        ? ticket.planner_harness.trim()
        : profileHarness);
    const cardOnHarness =
      (this.plannerChoiceEnabled() || Boolean(ticket.developer_harness?.trim())) &&
      profileName === "developer" &&
      command ===
        (ticket.developer_harness?.trim() || ticket.planner_harness?.trim() || profileHarness) &&
      Boolean(ticket.model?.trim());
    // The same choice `start` makes for the model it passes on.
    const profileModel = command === profileHarness ? profile.model.trim() : "";
    const defaultModel = command === defaults.harness ? defaults.model.trim() : "";
    const requested: ModelRequest =
      job?.model !== undefined
        ? { model: job.model.trim(), from: "planner" }
        : cardOnHarness
          ? { model: ticket.model?.trim() ?? "", from: "card" }
          : profileModel
            ? { model: profileModel, from: "agent" }
            : { model: defaultModel, from: "default" };
    if (requested.model === "") return this.start(ticket, worktree, attempt, job);
    const models = await this.modelsOf(command);
    if (!modelFitsHarness(command, requested.model, models)) {
      return this.refuseModel(ticket, { command, ...requested }, attempt, job);
    }
    return this.start(ticket, worktree, attempt, job, models);
  }

  /**
   * A model the harness does not list fails there, or is dropped without a word.
   * The ticket blocks with the reason, and no process starts. Only an in-progress
   * ticket blocks; a conflict repair from Review just reports the failure.
   */
  private refuseModel(
    ticket: Ticket,
    request: ModelRequest & { command: string },
    attempt: number,
    job?: RunJob,
  ): RunStatus {
    const profile = job?.profile ?? ticket.profile ?? "developer";
    // Each source has one place to fix it. The planner's pick on the card is
    // cleared here, so the next run falls back to the agent instead of
    // refusing again: there is nowhere to edit a card's model once it exists.
    const missing = `Model "${request.model}" isn't available on ${request.command}`;
    const advice = {
      card: {
        text: `${missing}. It was the planner's pick for this card, so it was removed from the card.`,
        unblock: `Mention @developer to continue on the developer agent's model, or pick one in Edit agents first.`,
      },
      agent: {
        text: `${missing}. It is the ${profile} agent's model.`,
        unblock: `Pick another model for the ${profile} in Edit agents, then mention @${profile} to continue.`,
      },
      default: {
        text: `${missing}. It is the default developer model.`,
        unblock: `Pick a model for the developer in Edit agents, then mention @developer to continue.`,
      },
      planner: {
        text: `${missing}. It is the planner's model, which the ${profile} runs on.`,
        unblock: `Pick another planner model in New task, then mention @${profile} again.`,
      },
    }[request.from];
    const text = advice.text;
    const record = this.db.startAgentRun(ticket.id, attempt, null, {
      profile,
      harness: request.command,
      model: request.model,
      source: job?.source ?? "ticket",
    });
    this.finishRecord(record.id, "failed", null, null, null, text);
    const failed: RunStatus = {
      ticketId: ticket.id,
      runId: record.id,
      label: "Run failed",
      tool: null,
      startedAt: Date.now(),
      endedAt: Date.now(),
      phase: "failed",
      profile,
      attempt,
      attempts: this.retry.maxAttempts,
      tail: [],
      error: text,
    };
    this.statuses.set(ticket.id, failed);
    this.onStatus(failed);
    if (this.db.getTicket(ticket.id)?.state === "in_progress") {
      this.db.transition(ticket.id, "blocked", {
        blocker_kind: "needs_human",
        blocker_reason: text,
        blocker_unblock: advice.unblock,
        ...(request.from === "planner" ? {} : { blocker_action: "edit_agents" as const }),
        ...(request.from === "card" ? { model: null } : {}),
      });
      this.db.addComment({ ticket_id: ticket.id, type: "system", author: "zelio", text });
    }
    return failed;
  }

  private async modelsOf(command: string): Promise<string[]> {
    return Promise.resolve()
      .then(() => this.listModels(command))
      .catch(() => []);
  }

  /**
   * `models` is the list of the run's harness when the card's model needs one;
   * absent means it is unknown, so the card's model is not used.
   */
  start(
    ticket: Ticket,
    worktree: Worktree,
    attempt = 1,
    job?: RunJob,
    models?: readonly string[],
  ): RunStatus {
    if (this.active.has(ticket.id)) throw new RunAlreadyActiveError(ticket.id);
    const testsFirstEnabled = this.testsFirstEnabled();

    const resolvedJob: RunJob = job ?? {
      prompt: buildTicketPrompt(
        ticket,
        {
          number: attempt,
          of: this.retry.maxAttempts,
        },
        this.db.listComments(ticket.id),
        absoluteAttachments(this.repoRoot, ticket.attachments),
      ),
      profile: ticket.profile ?? "developer",
      label: attempt > 1 ? `Attempt ${attempt} of ${this.retry.maxAttempts}` : "Starting",
      retry: true,
      source: "ticket",
    };

    // A stored row wins, so an edit on the Agents page is what the next run
    // actually uses. The static profile is only the fallback for a name that
    // predates the table.
    const profile = this.db.getProfile(resolvedJob.profile) ?? profileFor(resolvedJob.profile);
    const defaults = this.defaults();
    const command =
      resolvedJob.command?.trim() ||
      (resolvedJob.profile === "developer" ? ticket.developer_harness?.trim() : "") ||
      (this.plannerChoiceEnabled() &&
      resolvedJob.profile === "developer" &&
      ticket.planner_harness?.trim()
        ? ticket.planner_harness.trim()
        : profile.harness.trim() || defaults.harness);
    // A profile's model is named by its own harness, so it applies only on that
    // harness: a send-back pinned to an earlier one never gets the new model.
    const profileHarness = profile.harness.trim() || defaults.harness;
    // A card's model is named by the developer harness, so it applies only to a
    // developer run on that harness, and only if that harness lists it. Anything
    // else runs on the default model, which is the one the board records. The
    // person's switch decides whether the planner's choice applies at all.
    const cardModel =
      (this.plannerChoiceEnabled() || Boolean(ticket.developer_harness?.trim())) &&
      resolvedJob.profile === "developer" &&
      command ===
        (ticket.developer_harness?.trim() || ticket.planner_harness?.trim() || profileHarness) &&
      models !== undefined &&
      models.length > 0 &&
      modelFitsHarness(command, ticket.model?.trim() ?? "", models)
        ? (ticket.model?.trim() ?? "")
        : "";
    // A job that names its model (the reviewer's planner setup) uses exactly
    // that; an empty one means the harness default, never the profile's.
    const model =
      resolvedJob.model !== undefined
        ? resolvedJob.model.trim()
        : cardModel ||
          (command === profileHarness ? profile.model.trim() : "") ||
          (command === defaults.harness ? defaults.model : "");
    // A pi run can seed its own session id before the process starts. Codex
    // returns a thread id instead, so its row stays open until that arrives.
    const seedId = !this.runtime.sessionIdFromHarness?.(command);

    // The workflow belongs to the stage, not to the ticket. Every writer run in
    // In Progress gets it: a first start, a retry, an unblock, a send-back, and
    // a mention. A reviewer reads the Review column's instructions, which is a
    // different list: no checks, and board rules that forbid editing. A conflict
    // repair started from Review is neither, and takes no workflow.
    const stage: WorkflowStage = resolvedJob.stage ?? "in_progress";
    // A card for an added repo runs only its own verify commands: the board's
    // stage checks were written for the home repo and would fail there.
    const takesWorkflow =
      !resolvedJob.outsideStage && !ticket.repo && (profile.touchesRepo || stage === "review");
    const workflow: StageWorkflow = takesWorkflow
      ? this.db.getStageWorkflow(stage)
      : emptyWorkflow();
    const snapshot = hasWorkflow(workflow) ? { stage, workflow } : null;

    // The row carries the conversation, not just the attempt: a resume is given
    // the id it already had, and a fresh run seeds one so the next restart has
    // something to reopen.
    const record = this.db.startAgentRun(ticket.id, attempt, snapshot, {
      id: resolvedJob.sessionId ?? null,
      resumeCount: resolvedJob.resumes ?? 0,
      profile: resolvedJob.profile,
      harness: command,
      model: model || null,
      source: resolvedJob.source,
      prompt: resolvedJob.originalPrompt ?? resolvedJob.prompt,
      systemPrompt: resolvedJob.systemPrompt ?? null,
      seedId,
    });
    const statusToken = randomBytes(24).toString("hex");
    // A verified ticket's developer is told the board checks and publishes: it
    // never commits, pushes or reports Review, so it gets its own doctrine.
    const verified =
      resolvedJob.profile === "developer" &&
      stage === "in_progress" &&
      !resolvedJob.outsideStage &&
      (ticket.verify ?? []).length > 0;
    const defaultPrompt = verified ? VERIFIED_CODING_AGENT_PROMPT : CODING_AGENT_PROMPT;
    const basePrompt = resolvedJob.systemPrompt ?? defaultPrompt;
    // Empty extra prompt must leave the prompt untouched, including "undefined"
    // so the runtime applies its own default exactly as before. A verified run
    // always names its prompt, because the runtime default is the unverified one.
    const extraPrompt = profile.extraPrompt.trim()
      ? withExtraInstructions(basePrompt, profile.extraPrompt)
      : (resolvedJob.systemPrompt ?? (verified ? VERIFIED_CODING_AGENT_PROMPT : undefined));
    // A developer in In Progress is told how long each of its checks took the
    // last time the board ran them, so a slow one is run once and waited out.
    // A command the board has never timed adds nothing.
    const timedCommands =
      resolvedJob.profile === "developer" && stage === "in_progress" && !resolvedJob.outsideStage
        ? [...(ticket.verify ?? []), ...workflow.checks].map((check) => check.command)
        : [];
    const timings = timedCommands.length
      ? commandTimingsSection(
          timedCommands,
          this.db.commandDurations(ticket.repo ?? null, timedCommands),
        )
      : "";
    const profilePrompt = timings ? `${extraPrompt ?? defaultPrompt}\n\n${timings}` : extraPrompt;
    // The repository's own AGENTS.md/CLAUDE.md comes before the workflow: it is
    // the person's standing word on this repo, and it is read at run time, so a
    // change to it takes effect on the next run without touching the board.
    const instructions = profile.touchesRepo
      ? readRepoInstructions(
          this.rootFor ? this.rootFor(ticket) : this.repoRoot,
          undefined,
          this.runtime.instructionFilesFromHarness?.(command) ?? [],
        )
      : { files: [], text: "" };
    // The skills the planner chose for the card, read now so a skill disabled or
    // deleted since is simply absent. The harness loads none of its own.
    const skills =
      resolvedJob.profile === "developer" && (ticket.skills ?? []).length > 0
        ? chosenSkills(ticket.skills, readSkills(this.skills))
        : [];
    // The workflow section goes last: it closes by restating the board rules no
    // standing instruction may override, so it has to be the final thing the run
    // reads. With nothing configured it is a no-op and the prompt is untouched.
    const systemPrompt =
      hasWorkflow(workflow) ||
      instructions.text ||
      instructions.loadedByHarness?.length ||
      skills.length > 0
        ? buildRunSystemPrompt(profilePrompt ?? defaultPrompt, stage, workflow, instructions, {
            verified,
            skills,
          })
        : profilePrompt;
    const status: RunStatus = {
      ticketId: ticket.id,
      runId: record.id,
      label: resolvedJob.label ?? "Starting",
      tool: null,
      startedAt: Date.now(),
      phase: "running",
      ...(resolvedJob.profile === "developer" ? { executionPhase: "inspect" as const } : {}),
      profile: resolvedJob.profile,
      ...(resolvedJob.sourceCommentId ? { requestCommentId: resolvedJob.sourceCommentId } : {}),
      attempt,
      attempts: this.retry.maxAttempts,
      tail: [],
      actions: [],
      ...(snapshot ? { workflow: workflowSummary(stage, workflow) } : {}),
    };

    // Tests first applies to the ticket's own brief, not to a person's send-back:
    // a follow-up may change what the tests should say. The phase is read back
    // from the board's approval comment, so a restart or a retry picks it up.
    const approved =
      testsFirstEnabled &&
      resolvedJob.profile === "developer" &&
      resolvedJob.source === "ticket" &&
      !resolvedJob.outsideStage &&
      ticket.verify.length > 0
        ? { tests: approvedTests(this.db.listComments(ticket.id)) }
        : null;
    const testsPhase = !approved ? null : approved.tests ? "implement" : "tests";
    const phaseBrief =
      resolvedJob.sessionId || !testsPhase
        ? ""
        : testsPhase === "tests"
          ? TESTS_FIRST_PROMPT
          : implementPrompt(approved!.tests!.sha, approved!.tests!.files);

    // Read before the harness starts, so no edit of the run can land in it.
    const startTree =
      resolvedJob.profile === "developer" && resolvedJob.expectsChange
        ? worktreeTree(worktree.path)
        : null;
    let run: AgentRun;
    try {
      const boardUrl = this.statusBaseUrl.replace(/\/$/, "");
      const env: Record<string, string> = {
        ZELIO_TICKET_ID: ticket.id,
        ZELIO_BOARD_URL: boardUrl,
        ZELIO_STATUS_URL: `${boardUrl}/api/tickets/${encodeURIComponent(ticket.id)}/status`,
        ZELIO_TICKET_TOKEN: statusToken,
      };
      if (this.agentPath) env.PATH = `${this.agentPath}:${process.env.PATH ?? ""}`;
      // A harness may create its own session directory; making it first costs
      // one syscall and removes the chance that every run fails on a missing
      // parent under `.zelio`.
      const sessionDir = this.sessionDir;
      mkdirSync(sessionDir, { recursive: true });
      const prompt =
        resolvedJob.profile === "developer" &&
        resolvedJob.source === "ticket" &&
        !resolvedJob.sessionId
          ? `${resolvedJob.prompt}\n\n${buildDeveloperContextPack(worktree.path, ticket)}${phaseBrief ? `\n\n${phaseBrief}` : ""}`
          : resolvedJob.prompt;
      run = this.runtime.spawn(worktree.path, prompt, {
        env,
        thinking: resolvedJob.thinking ?? ticket.thinking ?? profile.thinking,
        model: model || undefined,
        command,
        readOnly: !profile.touchesRepo,
        systemPrompt,
        shellGuard: resolvedJob.profile === "developer",
        reporting: resolvedJob.profile === "developer" && !resolvedJob.outsideStage,
        ...(resolvedJob.profile === "developer" &&
        stage === "in_progress" &&
        !resolvedJob.outsideStage
          ? { continuationPrompt: () => this.continuationPrompt(ticket.id, record.id) }
          : {}),
        // The session lives beside the board's database, never in the person's
        // home directory: a board is one repo, and its conversations go with it.
        sessionId: record.session_id ?? (seedId ? record.id : undefined),
        sessionDir,
      });
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : "the agent could not start";
      this.finishRecord(record.id, "failed", null, null, null, error);
      const failed: RunStatus = {
        ...status,
        label: "Run failed",
        phase: "failed",
        endedAt: Date.now(),
        error,
      };
      this.statuses.set(ticket.id, failed);
      this.onStatus(failed);
      return failed;
    }

    const active: ActiveRun = {
      run,
      job: resolvedJob,
      command,
      status,
      statusToken,
      testsFirstEnabled,
      startHead: worktreeHead(worktree.path),
      cancelled: false,
      settled: false,
      continuations: 0,
      emittedCommits: new Set(),
      emittedPrUrl: null,
      output: [],
      partial: "",
      actions: [],
      toolCalls: new Map(),
      commandEvidence: [...(resolvedJob.resumeEvidence ?? [])],
      developerCommandEvidence: [],
      checks:
        stage === "in_progress" && !resolvedJob.outsideStage
          ? workflow.checks.map((check) => ({ label: check.label, command: check.command }))
          : [],
      verifyRounds: 0,
      handoffRounds: 0,
      verified: ticket.verify.length > 0,
      repeat: { key: "", count: 0 },
      nudged: false,
      redSentBack: false,
      startTree,
      idleSentBack: false,
      testsPhase,
      approved: testsPhase === "implement" ? (approved?.tests ?? null) : null,
      gating: false,
      gateAbort: new AbortController(),
      worktreePath: worktree.path,
      tokens: null,
      ...(resolvedJob.profile === "developer" ? { executionPhase: "inspect" as const } : {}),
      ...(this.watchdog &&
      run.sendMessage &&
      resolvedJob.profile === "developer" &&
      stage === "in_progress" &&
      !resolvedJob.outsideStage
        ? {
            watchdog: {
              tick: 0,
              busy: false,
              checks: 0,
              steers: 0,
              quietUntil: 0,
              lastCheckAt: Date.now(),
              lastSeq: 0,
              edited: false,
              fingerprint: null,
              unchangedTicks: 0,
              offPlan: new Set<string>(),
              looks: [],
            },
          }
        : {}),
    };
    if (active.commandEvidence.length)
      this.db.recordCommandEvidence(record.id, active.commandEvidence);
    this.active.set(ticket.id, active);
    this.statuses.set(ticket.id, status);
    this.onStatus(status);
    void this.execute(ticket.id, worktree, record.id, active);
    return status;
  }

  private async continuationPrompt(ticketId: string, runId: string): Promise<string | undefined> {
    await this.evidenceCaughtUp(ticketId, runId);
    const gate = await this.completionGate(ticketId, runId, false);
    if (gate.kind === "completed" || gate.kind === "escalated") return undefined;
    if (gate.kind === "continue") {
      const current = this.active.get(ticketId);
      if (current?.status.runId === runId) {
        this.update(ticketId, current, {
          label: gate.label ?? `Fixing checks (round ${current.verifyRounds}/${MAX_VERIFY_ROUNDS})`,
          tool: null,
        });
      }
      return gate.prompt;
    }

    const active = this.active.get(ticketId);
    if (
      !active ||
      active.status.runId !== runId ||
      active.cancelled ||
      active.settled ||
      active.continuations >= MAX_TURN_CONTINUATIONS ||
      this.db.getTicket(ticketId)?.state !== "in_progress"
    )
      return undefined;

    active.continuations += 1;
    this.update(ticketId, active, {
      label: `Continuing (${active.continuations}/${MAX_TURN_CONTINUATIONS})`,
      tool: null,
    });
    return CONTINUATION_PROMPT;
  }

  /**
   * A harness asks "keep going?" the moment it reads its own settle, which can
   * be before the event loop has recorded the command that just finished: the
   * loop hashes the worktree for that evidence asynchronously. Wait until every
   * queued event has been handled, so the gate never misses a passing check
   * the developer just ran.
   */
  private async evidenceCaughtUp(ticketId: string, runId: string): Promise<void> {
    for (;;) {
      // Queued events reach the loop as microtasks; this runs after them.
      await new Promise<void>((resolve) => setImmediate(resolve));
      const active = this.active.get(ticketId);
      if (!active || active.status.runId !== runId || !active.evidencePending) return;
      await active.evidencePending.catch(() => null);
    }
  }

  /**
   * The board's own completion check for a verified In Progress ticket. The
   * ticket's verify commands and the stage checks run in the worktree; when they
   * pass, the board commits, pushes, opens the pull request and records the
   * result. Anything else is a skip, which leaves the run to the ordinary flow.
   */
  private async completionGate(
    ticketId: string,
    runId: string,
    final: boolean,
  ): Promise<GateOutcome> {
    const active = this.active.get(ticketId);
    const ticket = this.db.getTicket(ticketId);
    const job = active?.job;
    if (
      !active ||
      !ticket ||
      !job ||
      active.status.runId !== runId ||
      active.cancelled ||
      active.settled ||
      active.gating ||
      job.profile !== "developer" ||
      job.outsideStage ||
      (job.stage ?? "in_progress") !== "in_progress" ||
      ticket.state !== "in_progress" ||
      ticket.verify.length === 0
    )
      return { kind: "skip" };

    active.gating = true;
    this.update(ticketId, active, { label: "Verifying", tool: null });
    try {
      return await this.verifyTicket(ticketId, runId, active, ticket, final);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "zelio",
        text: `The board could not verify this run: ${message}`,
      });
      return { kind: "skip" };
    } finally {
      active.gating = false;
    }
  }

  private async verifyTicket(
    ticketId: string,
    runId: string,
    active: ActiveRun,
    ticket: Ticket,
    final: boolean,
  ): Promise<GateOutcome> {
    const cwd = active.worktreePath;
    const max = MAX_VERIFY_ROUNDS;

    if (active.testsPhase === "tests")
      return this.testsGate(ticketId, runId, active, ticket, final);

    const changed = await hasTicketChanges(cwd);
    if (!this.isLive(ticketId, active)) return { kind: "skip" };
    if (!changed) {
      return this.failRound(ticketId, runId, active, final, {
        prompt: NO_CHANGES_PROMPT,
        summary: "no changes for the ticket",
        blocked: {
          summary: `The ticket still has no changes after ${max} verification rounds.`,
          reason: `the worktree still has no changes for the ticket after ${max} verification rounds`,
          unblock:
            "Implement the ticket so its Verify commands pass, then mention @developer to continue.",
          detail: "",
        },
      });
    }

    // The ticket has work, but this run may have added none: a run told to make
    // a change that ends after reading files is not done because an earlier
    // run's work still passes. It is sent back once; a second time it goes on,
    // because a question needs no edit. Only a run asked for a change has a
    // start tree to compare with.
    const nowTree = active.startTree === null ? null : worktreeTree(cwd);
    const idle = nowTree !== null && nowTree === active.startTree;
    if (idle && !active.idleSentBack) {
      active.idleSentBack = true;
      const nowPrint = await worktreeFingerprint(cwd);
      if (!this.isLive(ticketId, active)) return { kind: "skip" };
      return this.failRound(ticketId, runId, active, final, {
        prompt: IDLE_RUN_PROMPT,
        summary: "the run changed nothing",
        check: "the run changed nothing",
        fingerprint: nowPrint,
        blocked: {
          summary: `The run still changed nothing after ${max} rounds.`,
          reason: `the run ended without changing the worktree after ${max} verification rounds`,
          unblock: "Make the requested change, then mention @developer to continue.",
          detail: "",
        },
      });
    }

    // Requiring a local pass before this stage makes the handoff meaningful:
    // otherwise the board would be the first actor to discover a known failure.
    // Evidence is tied to both a completed bash call and the exact worktree
    // content at its end; edits after the pass make it stale.
    const currentRevision = await evidenceRevision(cwd);
    if (!this.isLive(ticketId, active)) return { kind: "skip" };
    const inFlightCommands = [...active.toolCalls.values()]
      .filter((call) => call.tool === "bash" && call.command)
      .flatMap((call) => {
        const base = unpipedCommand(call.command!);
        return base ? [call.command!, base] : [call.command!];
      });
    const missingDeveloperChecks = ticket.verify.filter(
      (check) =>
        !developerCheckPassed(
          check.command,
          active.developerCommandEvidence,
          inFlightCommands,
          currentRevision,
        ),
    );
    if (missingDeveloperChecks.length) {
      const commands = missingDeveloperChecks.map((check) => `\`${check.command}\``).join(", ");
      const repeated = repeatedVerifyFailure(
        missingDeveloperChecks,
        active.developerCommandEvidence,
      );
      return this.failRound(ticketId, runId, active, final, {
        handoffOnly: true,
        prompt: repeated
          ? `The Verify command \`${repeated.command}\` failed twice on unchanged work. Do not simply rerun it. Inspect the failure output, failing test, setup and relevant code; identify the cause or missing evidence first. Stay within the ticket's authorization. Before handing this ticket to the board, finish these Verify commands yourself, each in its own shell call and exactly as written: ${commands}.`
          : `Before handing this ticket to the board, run and finish these Verify commands yourself, each in its own shell call and exactly as written, without piping the output through tail, head or grep: ${commands}. The board will wait for your checks before its next verification. A command that is still running, failed, or passed before your latest edits does not count. If the shell returns a session id, keep reading that same session until it exits, then fix any failure and run the command again.`,
        summary: `the developer did not finish Verify: ${missingDeveloperChecks.map((check) => check.label).join(", ")}`,
        blocked: {
          summary: `The developer did not finish the ticket's Verify command after ${MAX_VERIFY_ROUNDS} handoff attempts.`,
          reason: `the developer did not record completed passing runs of ${commands} against the current worktree after ${MAX_VERIFY_ROUNDS} handoff attempts`,
          unblock: `Run ${commands} in the ticket worktree, fix any failure, and continue the ticket.`,
          detail: "",
        },
      });
    }

    // Implementing against approved tests: they may be fixed and may grow, but
    // no approved check may go.
    if (active.testsPhase === "implement" && active.approved) {
      const weakened = await weakenedTests(cwd, active.approved.sha, active.approved.files);
      if (!this.isLive(ticketId, active)) return { kind: "skip" };
      if (weakened.length > 0) {
        const fingerprint = await worktreeFingerprint(cwd);
        if (!this.isLive(ticketId, active)) return { kind: "skip" };
        return this.failRound(ticketId, runId, active, final, {
          prompt: testsChangedPrompt(weakened),
          summary: "an approved check was removed",
          check: "approved tests kept",
          fingerprint,
          blocked: {
            summary: `The approved tests were still changed after ${max} rounds.`,
            reason: `approved checks in ${weakened.map((item) => item.file).join(", ")} were removed or changed after ${max} verification rounds`,
            unblock:
              "Restore the approved tests, or mention @developer with the change you want to the tests.",
            detail: "",
          },
        });
      }
    }

    const checks = [...ticket.verify, ...active.checks];
    const env = this.agentPath
      ? { ...process.env, PATH: `${this.agentPath}:${process.env.PATH ?? ""}` }
      : process.env;
    const results = await runChecks(cwd, checks, {
      env,
      signal: active.gateAbort.signal,
      rerunFailed: true,
    });
    if (!this.isLive(ticketId, active)) return { kind: "skip" };

    // A check that exited or hit its timeout ran for a real duration; one that
    // never started or was aborted did not, and leaves the last one in place.
    for (const result of results) {
      if (result.exitCode === null && !result.timedOut) continue;
      this.db.recordCommandDuration(ticket.repo ?? null, result.command, result.durationMs);
    }

    for (const result of results.filter((item) => item.flaky)) {
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "zelio",
        text: `Check "${result.label}" failed once and passed on rerun, so the board counted it as passed. It looks flaky: \`${result.command}\`.`,
      });
    }

    for (const result of results) {
      active.commandEvidence.push({
        id: randomUUID(),
        command: result.command,
        outcome: result.passed ? "passed" : "failed",
        revision: null,
      });
    }
    active.commandEvidence = active.commandEvidence.slice(-64);
    this.db.recordCommandEvidence(runId, active.commandEvidence);
    // The board's checks land in the trace, so a timeout reads as a timeout
    // there rather than hiding behind the agent's own passing run.
    active.actions = checkActions(active.actions, results);
    this.update(ticketId, active, { actions: active.actions });

    const failed = results.find((result) => !result.passed);
    if (failed) {
      const detail = failureReport(results);
      const fingerprint = await worktreeFingerprint(cwd);
      if (!this.isLive(ticketId, active)) return { kind: "skip" };
      return this.failRound(ticketId, runId, active, final, {
        prompt: `${VERIFY_FAILED_PROMPT}\n\n${detail}`,
        summary: failed.timedOut ? `${failed.label} timed out` : failed.label,
        outcome: failed.timedOut ? "Check timed out" : "Check failed",
        check: failed.label,
        fingerprint,
        blocked: {
          summary: `The board's checks still fail after ${max} rounds.`,
          reason: `Check "${failed.label}" still fails after ${max} verification rounds: ${failed.command}`,
          unblock:
            "Fix the failing check or correct the ticket's verify commands, then mention @developer to continue.",
          detail,
        },
      });
    }

    // Passing checks must also fail on the code before the change; otherwise
    // they prove nothing, and the developer is asked for tests that do.
    if (this.redCheckEnabled) {
      this.update(ticketId, active, {
        label: "Checking the tests fail without the change",
        tool: null,
      });
      const red = await redCheck(cwd, ticket.verify, { env, signal: active.gateAbort.signal });
      if (!this.isLive(ticketId, active)) return { kind: "skip" };
      if (red.kind === "proves-nothing" && active.redSentBack) {
        this.db.addComment({
          ticket_id: ticketId,
          type: "system",
          author: "zelio",
          text: RED_CHECK_STILL_PASSES,
        });
      } else if (red.kind === "proves-nothing") {
        active.redSentBack = true;
        const fingerprint = await worktreeFingerprint(cwd);
        if (!this.isLive(ticketId, active)) return { kind: "skip" };
        return this.failRound(ticketId, runId, active, final, {
          prompt: `${RED_CHECK_PROMPT}\n\nTest files the board copied onto the old code: ${red.testFiles.join(", ") || "none"}`,
          summary: "the tests pass without the change",
          check: "tests fail without the change",
          fingerprint,
          blocked: {
            summary: `The ticket's tests still pass without the change after ${max} rounds.`,
            reason: `The Verify commands pass on the code before the change after ${max} verification rounds, so they do not test the ticket`,
            unblock:
              "Add tests that fail without the change, or correct the ticket's verify commands, then mention @developer to continue.",
            detail: "",
          },
        });
      }
      if (red.kind === "unavailable") {
        this.db.addComment({
          ticket_id: ticketId,
          type: "system",
          author: "zelio",
          text: `The board could not check that the tests fail without the change: ${red.reason}`,
        });
      }
    }

    // Checks prove what they test; the review asks whether the person got what
    // they asked for, before anything is committed or published.
    const review = await this.autoReview(ticketId, active, ticket);
    if (review) return review;
    if (!this.isLive(ticketId, active)) return { kind: "skip" };

    const branch = ticket.branch?.trim() || (await currentBranch(cwd));
    if (!this.isLive(ticketId, active)) return { kind: "skip" };
    const commit = await commitTicketWork(cwd, commitMessage(ticket.title, branch));
    if (!this.isLive(ticketId, active)) return { kind: "skip" };
    if (commit.error) {
      const hook = `The commit hook failed:\n\n\`\`\`text\n${commit.error}\n\`\`\``;
      return this.failRound(ticketId, runId, active, final, {
        prompt: `${VERIFY_FAILED_PROMPT}\n\n${hook}`,
        summary: "the commit hook failed",
        blocked: {
          summary: `The commit hook still fails after ${max} rounds.`,
          reason: `The commit hook still fails after ${max} verification rounds`,
          unblock: "Fix the commit hook failure, then mention @developer to continue.",
          detail: hook,
        },
      });
    }

    const prBody = [
      `## Goal\n\n${ticket.goal.trim() || ticket.title}`,
      `## Acceptance\n\n${ticket.acceptance.trim() || "See the ticket."}`,
      [
        "## Verified by Zelio",
        ...results.map(
          (result) =>
            `- ${result.label}: \`${result.command}\` — passed in ${seconds(result.durationMs)}s`,
        ),
      ].join("\n"),
    ].join("\n\n");
    const publish: PublishResult = branch
      ? await publishBranch(
          cwd,
          branch,
          { title: ticket.title, body: prBody },
          { gh: this.ghCommand },
        )
      : { pushed: false, prUrl: null, error: "the worktree is not on a branch" };
    if (!this.isLive(ticketId, active)) return { kind: "skip" };

    const summary = [
      `Verified by the board: ${results.length} ${results.length === 1 ? "check" : "checks"} passed.`,
      publish.prUrl ? `Pull request: ${publish.prUrl}.` : "",
      publish.error
        ? `Publishing failed: ${publish.error}. The work is committed on ${branch} at ${commit.head?.slice(0, 7) ?? "an unknown commit"}.`
        : "",
      commit.refused.length ? `Not committed (secret-looking): ${commit.refused.join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const report: RunResult = {
      outcome: "ready_for_review",
      summary,
      required_evidence: results.map((result) => ({
        requirement: result.label,
        result: "met" as const,
        evidence: `exit 0 in ${seconds(result.durationMs)}s`,
        command: result.command,
      })),
      remaining_assurance: [],
    };
    this.db.recordAgentResult(runId, report, resultComment(report));
    if (publish.prUrl) this.db.setPullRequest(ticketId, publish.prUrl);
    active.settled = true;
    this.update(ticketId, active, { label: "Finishing", tool: null });
    return { kind: "completed" };
  }

  /**
   * The end of a tests-only turn. The tests must be the only change, must fail
   * on the code as it is, and must pass the test review; then the board commits
   * them and the same session goes on to implement against them. Anything else
   * sends the turn back the way a failed check does.
   */
  private async testsGate(
    ticketId: string,
    runId: string,
    active: ActiveRun,
    ticket: Ticket,
    final: boolean,
  ): Promise<GateOutcome> {
    const cwd = active.worktreePath;
    const max = MAX_VERIFY_ROUNDS;
    const sendBack = async (prompt: string, summary: string, reason: string) => {
      const fingerprint = await worktreeFingerprint(cwd);
      if (!this.isLive(ticketId, active)) return { kind: "skip" } as const;
      return this.failRound(ticketId, runId, active, final, {
        prompt,
        summary,
        check: summary,
        fingerprint,
        blocked: {
          summary: `The tests were still not ready after ${max} rounds: ${summary}.`,
          reason: `${reason} after ${max} verification rounds`,
          unblock:
            "Write tests that fail on the current code and check what was asked, then mention @developer to continue.",
          detail: "",
        },
      });
    };

    const changes = await ticketChanges(cwd);
    if (!this.isLive(ticketId, active)) return { kind: "skip" };
    if (!changes) {
      // Without a base the board cannot tell tests from code; it does not hold
      // the ticket for that, and the run implements without the test phase.
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "zelio",
        text: "The board could not find the base to check the tests against, so this ticket skips the test phase.",
      });
      active.testsPhase = null;
      return this.verifyTicket(ticketId, runId, active, ticket, final);
    }
    const tests = changes.files.filter(isTestPath);
    const others = changes.files.filter((file) => !isTestPath(file));
    if (tests.length === 0) {
      return sendBack(TESTS_MISSING_PROMPT, "no tests were written", "no test file changed");
    }
    if (others.length > 0) {
      return sendBack(
        testsOnlyPrompt(others),
        "files outside tests changed",
        `files outside tests changed in the test phase (${others.join(", ")})`,
      );
    }

    // The code is untouched, so the ticket's checks run here exactly as they
    // would on the old code: one of them has to fail.
    this.update(ticketId, active, { label: "Checking the tests fail", tool: null });
    const env = this.agentPath
      ? { ...process.env, PATH: `${this.agentPath}:${process.env.PATH ?? ""}` }
      : process.env;
    const results = await runChecks(cwd, ticket.verify, { env, signal: active.gateAbort.signal });
    if (!this.isLive(ticketId, active)) return { kind: "skip" };
    if (results.length === ticket.verify.length && results.every((result) => result.passed)) {
      return sendBack(
        TESTS_PASS_ALREADY_PROMPT,
        "the tests pass without the change",
        "the tests pass on the code before the change",
      );
    }

    const diff = await testsDiff(cwd, changes.mergeBase, tests);
    if (!this.isLive(ticketId, active)) return { kind: "skip" };
    const review = await this.testReview(ticketId, active, ticket, diff);
    if (review) return review;
    if (!this.isLive(ticketId, active)) return { kind: "skip" };

    const commit = await commitTicketWork(cwd, `test: ${ticket.title}`);
    if (!this.isLive(ticketId, active)) return { kind: "skip" };
    if (commit.error || !commit.head) {
      const hook = commit.error
        ? `The commit hook failed:\n\n\`\`\`text\n${commit.error}\n\`\`\``
        : "The board could not commit the tests.";
      return sendBack(
        `${VERIFY_FAILED_PROMPT}\n\n${hook}`,
        "the tests could not be committed",
        "the tests could not be committed",
      );
    }
    this.db.addComment({
      ticket_id: ticketId,
      type: "system",
      author: "zelio",
      text: approvalComment(commit.head, tests),
    });
    active.testsPhase = "implement";
    active.approved = { sha: commit.head, files: tests };
    // The test phase's rounds were spent on the tests; implementing starts fresh.
    active.verifyRounds = 0;
    active.lastFailure = undefined;
    return {
      kind: "continue",
      prompt: implementPrompt(commit.head, tests),
      summary: "the tests were approved",
      label: "Implementing against the approved tests",
    };
  }

  /**
   * The reviewer reads the tests alone against the person's request. Null means
   * approve them: they passed, the review gave no usable answer or is not
   * configured, or it has sent them back as often as it may.
   */
  private async testReview(
    ticketId: string,
    active: ActiveRun,
    ticket: Ticket,
    diff: string,
  ): Promise<GateOutcome | null> {
    const reviewer = this.reviewer;
    if (!reviewer) return null;
    const note = (text: string) =>
      this.db.addComment({ ticket_id: ticketId, type: "system", author: "zelio", text });
    const earlier = this.db
      .listComments(ticketId)
      .filter(
        (comment) =>
          comment.author === "reviewer" &&
          comment.type === "review" &&
          comment.text.startsWith(TEST_REVIEW_HEADING),
      )
      .map((comment) => comment.text.slice(TEST_REVIEW_HEADING.length).trim());
    if (earlier.length >= MAX_TEST_REVIEWS) {
      note(
        `The test review sent the tests back ${MAX_TEST_REVIEWS} times; the board approves them as they are, with the last findings above for Review.`,
      );
      return null;
    }

    const round = earlier.length + 1;
    this.update(ticketId, active, { label: "Reviewing the tests", tool: null });
    let verdict: Awaited<ReturnType<ReviewConsultant>> = null;
    try {
      verdict = await reviewer({
        ticketId,
        title: ticket.title,
        goal: ticket.goal,
        outOfScope: ticket.out_of_scope,
        acceptance: ticket.acceptance,
        context: [...(ticket.context ?? [])],
        plan: ticket.plan ?? null,
        screenshots: absoluteAttachments(this.repoRoot, ticket.attachments),
        diff,
        round,
        earlier,
        worktreePath: active.worktreePath,
        focus: "tests",
      });
    } catch {
      verdict = null;
    }
    if (!this.isLive(ticketId, active)) return { kind: "skip" };
    if (!verdict || verdict.verdict === "none") {
      note(
        `The test review gave no usable answer${unusableReason(verdict)}, so the board approves the tests unreviewed.`,
      );
      return null;
    }
    if (verdict.verdict === "pass") {
      this.db.addComment({
        ticket_id: ticketId,
        type: "review",
        author: "reviewer",
        text: `Test review passed: ${verdict.summary}`,
      });
      return null;
    }
    this.db.addComment({
      ticket_id: ticketId,
      type: "review",
      author: "reviewer",
      text: `${TEST_REVIEW_HEADING}\n\n${verdict.findings}`,
    });
    return {
      kind: "continue",
      prompt: `${TEST_REVIEW_CHANGES_PROMPT}\n\n## Test review findings\n\n${verdict.findings}`,
      summary: "the test review asked for changes",
      label: `Revising the tests (round ${round}/${MAX_TEST_REVIEWS})`,
    };
  }

  /**
   * The automatic review between passing checks and publishing. Null means go
   * on and publish: the review passed, gave no usable answer, is not
   * configured, or has already sent this ticket back as often as it may. A
   * "changes" verdict returns the findings as the developer's next prompt.
   */
  private async autoReview(
    ticketId: string,
    active: ActiveRun,
    ticket: Ticket,
  ): Promise<GateOutcome | null> {
    const reviewer = this.reviewer;
    if (!reviewer) return null;
    const note = (text: string) =>
      this.db.addComment({ ticket_id: ticketId, type: "system", author: "zelio", text });

    const earlier = this.db
      .listComments(ticketId)
      .filter(
        (comment) =>
          comment.author === "reviewer" &&
          comment.type === "review" &&
          comment.text.startsWith(REVIEW_CHANGES_HEADING),
      )
      .map((comment) => reviewFindings(comment.text));
    if (earlier.length >= MAX_AUTO_REVIEWS) {
      note(
        `The automatic review sent this ticket back ${MAX_AUTO_REVIEWS} times; it goes to Review for you to decide, with the last findings above.`,
      );
      return null;
    }

    const round = earlier.length + 1;
    this.update(ticketId, active, { label: "Reviewing against the request", tool: null });
    const change = await ticketDiffWithBase(active.worktreePath);
    let verdict: Awaited<ReturnType<ReviewConsultant>> = null;
    try {
      verdict = await reviewer({
        ticketId,
        title: ticket.title,
        goal: ticket.goal,
        outOfScope: ticket.out_of_scope,
        acceptance: ticket.acceptance,
        context: [...(ticket.context ?? [])],
        plan: ticket.plan ?? null,
        screenshots: absoluteAttachments(this.repoRoot, ticket.attachments),
        diff: change.diff,
        diffBase: change.base,
        round,
        earlier,
        worktreePath: active.worktreePath,
        testsReviewed:
          active.testsFirstEnabled && approvedTests(this.db.listComments(ticketId)) !== null,
      });
    } catch {
      verdict = null;
    }
    if (!this.isLive(ticketId, active)) return { kind: "skip" };

    if (!verdict || verdict.verdict === "none") {
      note(
        `The automatic review gave no usable answer${unusableReason(verdict)}, so this ticket goes to Review unreviewed.`,
      );
      return null;
    }
    if (verdict.verdict === "pass") {
      this.db.addComment({
        ticket_id: ticketId,
        type: "review",
        author: "reviewer",
        text: `Automatic review passed: ${verdict.summary}`,
      });
      return null;
    }
    this.db.addComment({
      ticket_id: ticketId,
      type: "review",
      author: "reviewer",
      text: `${REVIEW_CHANGES_HEADING}\n\n${verdict.findings}${reviewBaseNote(change.base)}`,
    });
    return {
      kind: "continue",
      prompt: `${REVIEW_CHANGES_PROMPT}\n\n## Review findings\n\n${verdict.findings}${reviewBaseNote(change.base)}`,
      summary: "the automatic review asked for changes",
      label: `Addressing review (round ${round}/${MAX_AUTO_REVIEWS})`,
    };
  }

  /** One failed round: send the run back while rounds remain, otherwise block the ticket. */
  private failRound(
    ticketId: string,
    runId: string,
    active: ActiveRun,
    final: boolean,
    round: {
      prompt: string;
      summary: string;
      /** The check that failed, when a check did; a repeat is the same check again. */
      check?: string;
      /** The work when the round failed; null when it cannot be read. */
      fingerprint?: string | null;
      /** Keep developer handoff reminders independent from board verification rounds. */
      handoffOnly?: boolean;
      /** What the status line says about this round: "Check timed out" or "Check failed". */
      outcome?: string;
      blocked: { summary: string; reason: string; unblock: string; detail: string };
    },
  ): GateOutcome {
    const rounds = round.handoffOnly ? ++active.handoffRounds : ++active.verifyRounds;
    // The same check failing again on work that did not change is the developer
    // repeating itself: the lead is asked now, not after the rounds run out.
    const previous = active.lastFailure;
    const repeated =
      round.check !== undefined &&
      round.fingerprint != null &&
      previous?.check === round.check &&
      previous.fingerprint === round.fingerprint;
    active.lastFailure =
      round.check === undefined
        ? undefined
        : { check: round.check, fingerprint: round.fingerprint ?? null };
    const exhausted = rounds > MAX_VERIFY_ROUNDS;
    if (exhausted || repeated) {
      const { blocked } = round;
      const current = this.db.getTicket(ticketId);
      if (current && this.canConsultLead(current)) {
        active.leadRequest = {
          trigger: "checks_failing",
          reason: exhausted
            ? blocked.reason
            : `Check "${round.check}" failed again and the work did not change between the rounds.`,
          failure: blocked.detail,
        };
        active.settled = true;
        this.update(ticketId, active, { label: "Asking the lead", tool: null });
        return { kind: "escalated" };
      }
    }
    if (exhausted) {
      const { blocked } = round;
      const current = this.db.getTicket(ticketId);
      const report: RunResult = {
        outcome: "blocked",
        summary: blocked.summary,
        required_evidence: [],
        remaining_assurance: [],
        reason: `${current ? this.leadLimitNote(current) : ""}${blocked.reason}`,
        unblock: blocked.unblock,
      };
      const text = [resultComment(report), blocked.detail].filter(Boolean).join("\n\n");
      this.db.recordAgentResult(runId, report, text);
      active.settled = true;
      this.update(ticketId, active, { label: "Finishing", tool: null });
      return { kind: "escalated" };
    }
    // After the process has gone there is no session to send the prompt to.
    if (final)
      this.update(ticketId, active, { label: round.outcome ?? "Checks failed", tool: null });
    return {
      kind: "continue",
      prompt: round.prompt,
      summary: round.summary,
      ...(round.outcome && !round.handoffOnly
        ? { label: `${round.outcome}, fixing (round ${rounds}/${MAX_VERIFY_ROUNDS})` }
        : {}),
    };
  }

  /** Counts identical tool calls in a row; the fourth one sends the nudge, once per run. */
  private noteRepeat(active: ActiveRun, tool: string, args: unknown): void {
    if (!active.verified || active.nudged || !active.run.sendMessage) return;
    const key = `${tool} ${stableJson(args)}`;
    active.repeat = { key, count: active.repeat.key === key ? active.repeat.count + 1 : 1 };
    if (active.repeat.count < REPEAT_NUDGE_AT) return;
    active.nudged = true;
    void active.run.sendMessage(REPEAT_NUDGE).catch(() => false);
  }

  /** The watchdog's comments on a ticket that are steers, oldest first. */
  private watchdogSteers(ticketId: string): string[] {
    return this.db
      .listComments(ticketId)
      .filter((comment) => comment.author === "watchdog" && comment.text.startsWith(STEER_HEADING))
      .map((comment) => comment.text);
  }

  /**
   * One watchdog tick. The signals cost nothing; a model looks only when one
   * fires or the backstop comes due, never twice at once, and not during a
   * steer's cooldown or while the board's own checks run.
   */
  private async watchdogTick(
    ticketId: string,
    worktree: Worktree,
    runId: string,
    active: ActiveRun,
  ): Promise<void> {
    const dog = active.watchdog;
    const watchdog = this.watchdog;
    if (!dog || !watchdog || dog.busy) return;
    if (!this.isLive(ticketId, active) || active.gating) return;
    dog.busy = true;
    try {
      await this.watchdogLook(ticketId, worktree, runId, active, dog, watchdog);
    } finally {
      dog.busy = false;
    }
  }

  private async watchdogLook(
    ticketId: string,
    worktree: Worktree,
    runId: string,
    active: ActiveRun,
    dog: WatchdogRunState,
    watchdog: WatchdogOptions,
  ): Promise<void> {
    dog.tick += 1;

    const print = await worktreeFingerprint(worktree.path);
    dog.unchangedTicks = print !== null && print === dog.fingerprint ? dog.unchangedTicks + 1 : 0;
    dog.fingerprint = print;
    if (dog.tick < dog.quietUntil || dog.checks >= MAX_WATCHDOG_CHECKS) return;

    const ticket = this.db.getTicket(ticketId);
    if (!ticket || !this.isLive(ticketId, active) || active.gating) return;
    const calls = this.db.listToolCalls(runId);
    const { signals, offPlan } = watchdogSignals(calls, dog, {
      likelyFiles: ticket.likely_files,
      worktreePath: worktree.path,
    });
    const repeated = repeatedVerifyFailure(ticket.verify, active.developerCommandEvidence);
    if (repeated && repeated.id !== dog.repeatFailureId) {
      signals.push({
        kind: "repeating",
        text: `Verify command "${repeated.command}" failed twice on unchanged work; investigate before rerunning`,
      });
      dog.repeatFailureId = repeated.id;
    }
    const now = Date.now();
    const due = now - dog.lastCheckAt >= (watchdog.backstopMs ?? WATCHDOG_BACKSTOP_MS);
    if (signals.length === 0 && !due) return;

    // The window moves on now, so what this look answers is not raised again.
    const window = calls.filter((call) => call.seq > dog.lastSeq);
    dog.lastSeq = calls.at(-1)?.seq ?? dog.lastSeq;
    dog.edited ||= window.some(
      (call) => (call.tool === "edit" || call.tool === "write") && call.state === "done",
    );
    for (const path of offPlan) dog.offPlan.add(path);
    if (signals.some((signal) => signal.kind === "stalled")) dog.unchangedTicks = 0;
    dog.checks += 1;
    dog.lastCheckAt = now;

    const reasons =
      signals.length > 0
        ? signals.map((signal) => signal.text)
        : ["routine look: nothing has looked at this run for a while"];
    const look: WatchdogLook = { at: now - active.status.startedAt, reasons, answer: "pending" };
    dog.looks.push(look);
    const row = `watchdog-${runId}-${dog.looks.length}`;
    this.showLook(ticketId, active, look, row);
    const answered = (answer: WatchdogLook["answer"]) => {
      look.answer = answer;
      this.showLook(ticketId, active, look, row);
    };

    const decision: WatchdogDecision | null = await watchdog
      .consult({
        ticketId,
        title: ticket.title,
        goal: ticket.goal,
        outOfScope: ticket.out_of_scope,
        acceptance: ticket.acceptance,
        likelyFiles: [...ticket.likely_files],
        verify: ticket.verify,
        reasons,
        minutes: Math.round((now - active.status.startedAt) / 60_000),
        leadGuidance: this.db
          .listComments(ticketId)
          .filter((comment) => comment.author === "lead")
          .map((comment) => comment.text),
        earlierSteers: this.watchdogSteers(ticketId),
        steersLeft: MAX_WATCHDOG_STEERS - dog.steers,
        calls: callLines(calls),
        diff: await ticketDiff(worktree.path, 8_000),
        worktreePath: worktree.path,
      })
      .catch(() => null);

    // No answer is "continue": a watchdog that fails is a look that did not happen.
    if (!decision || decision.decision === "continue") {
      answered(decision ? "continue" : "none");
      return;
    }
    // An answer that lands after the run ended or reached its checks is not applied.
    if (!this.isLive(ticketId, active) || active.gating) return;

    if (
      decision.decision === "steer" &&
      dog.steers < MAX_WATCHDOG_STEERS &&
      active.run.sendMessage
    ) {
      const accepted = await active.run
        .sendMessage(
          `A message from the board's watchdog, which is watching this run: ${decision.message}`,
        )
        .catch(() => false);
      if (!accepted || !this.isLive(ticketId, active)) {
        answered("none");
        return;
      }
      answered("steer");
      dog.steers += 1;
      dog.quietUntil = dog.tick + 1 + WATCHDOG_COOLDOWN_TICKS;
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "watchdog",
        text: [
          `${STEER_HEADING} ${dog.steers} of ${MAX_WATCHDOG_STEERS}:`,
          "",
          decision.message,
          "",
          `Why it looked: ${reasons.join("; ")}`,
        ].join("\n"),
        run_id: runId,
      });
      return;
    }

    const reason =
      decision.decision === "escalate"
        ? decision.reason
        : `the run still needed steering after ${MAX_WATCHDOG_STEERS} messages: ${decision.message}`;
    if (!this.canConsultLead(ticket)) {
      // Nothing more a look can do for this run; stop paying for them.
      dog.checks = MAX_WATCHDOG_CHECKS;
      answered("lead_unavailable");
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "watchdog",
        text: `The watchdog would hand this run to the lead, but the lead is not available for this ticket, so the run goes on. Reason: ${reason}`,
        run_id: runId,
      });
      return;
    }
    this.db.addComment({
      ticket_id: ticketId,
      type: "system",
      author: "watchdog",
      text: `The watchdog stopped this run for the lead: ${reason}`,
      run_id: runId,
    });
    answered("escalate");
    // Settled first, so the abort reads as the board's own stop and the
    // completion gate skips a run that did not finish.
    active.leadRequest = { trigger: "drifting", reason, failure: "" };
    active.settled = true;
    this.update(ticketId, active, { label: "Asking the lead", tool: null });
    active.run.abort();
  }

  /**
   * A look's row in the run trace: "looking" while it is out, its answer once it
   * has one. Only the run that is still the ticket's current one is republished,
   * so a late answer never overwrites a finished run's status.
   */
  private showLook(ticketId: string, active: ActiveRun, look: WatchdogLook, id: string): void {
    const label = lookLabel(look);
    const done = look.answer !== "pending";
    active.actions = active.actions.some((action) => action.id === id)
      ? active.actions.map((action) =>
          action.id === id
            ? { ...action, label, state: done ? "done" : "running", endedAt: Date.now() }
            : action,
        )
      : startAction(active.actions, {
          tool: "watchdog",
          label,
          detail: look.reasons.join("; ").slice(0, 160),
          callId: id,
        });
    if (this.active.get(ticketId) === active) {
      this.update(ticketId, active, { actions: active.actions });
    }
  }

  private isLive(ticketId: string, active: ActiveRun): boolean {
    return (
      this.active.get(ticketId) === active &&
      !active.cancelled &&
      !active.settled &&
      this.db.getTicket(ticketId)?.state === "in_progress"
    );
  }

  cancel(ticketId: string): boolean {
    const active = this.active.get(ticketId);
    if (!active) return false;
    active.cancelled = true;
    this.update(ticketId, active, { label: "Cancelling", tool: null });
    active.gateAbort.abort();
    active.run.abort();
    return true;
  }

  /**
   * The agent said what happened, so the process has done its job. Stop it
   * without recording a user cancellation; the ticket move is the record.
   */
  settle(ticketId: string): boolean {
    const active = this.active.get(ticketId);
    if (!active || active.settled || active.cancelled) return false;
    active.settled = true;
    this.update(ticketId, active, { label: "Finishing", tool: null });
    active.run.abort();
    return true;
  }

  async reportResult(
    ticketId: string,
    report: RunResult,
  ): Promise<{ ok: true; ticket: Ticket; escalated?: true } | { ok: false; error: string }> {
    const active = this.active.get(ticketId);
    if (!active || active.cancelled || active.job.outsideStage || active.job.stage === "review") {
      return { ok: false, error: "no writable ticket run is accepting results" };
    }
    if (
      report.outcome === "ready_for_review" &&
      (this.db.getTicket(ticketId)?.verify.length ?? 0) > 0
    ) {
      return {
        ok: false,
        error:
          "This ticket is verified by the board. End your turn instead: the board runs its checks and, if they pass, commits, pushes, opens the pull request and moves the ticket to Review. Do not report Review yourself.",
      };
    }
    const recorded = this.db.getAgentRun(active.status.runId)?.result_report;
    if (recorded) {
      const ticket = this.db.getTicket(ticketId);
      return JSON.stringify(recorded) === JSON.stringify(report) && ticket
        ? { ok: true, ticket }
        : { ok: false, error: "this run already accepted a different result" };
    }
    if (active.settled || this.db.getTicket(ticketId)?.state !== "in_progress") {
      return { ok: false, error: "this run is no longer In Progress" };
    }
    if (report.outcome === "ready_for_review") {
      const revision = await evidenceRevision(active.worktreePath);
      if (!revision)
        return {
          ok: false,
          error:
            "could not identify current worktree inputs; verification evidence cannot be confirmed",
        };
      for (const item of report.required_evidence) {
        if (!item.command) continue;
        const command = stripWorktreeCd(item.command);
        const observed = active.commandEvidence.findLast((entry) => entry.command === command);
        if (!observed || observed.outcome !== "passed" || observed.revision !== revision) {
          return {
            ok: false,
            error: `No current passed evidence for: ${command}. A running, failed, stale, or unobserved command cannot establish this requirement. Continue the required implementation/verification.`,
          };
        }
      }
    }
    // Hashing yields; cancellation or another accepted report must still win.
    if (
      this.active.get(ticketId) !== active ||
      active.cancelled ||
      active.settled ||
      this.db.getTicket(ticketId)?.state !== "in_progress"
    ) {
      return { ok: false, error: "the run changed while this result was being validated" };
    }
    if (report.outcome === "blocked") {
      // A verified ticket's blocker goes to the lead first; the run ends here
      // either way, so the developer's report becomes the lead's question.
      const current = this.db.getTicket(ticketId);
      if (current && this.canConsultLead(current)) {
        this.db.addComment({
          ticket_id: ticketId,
          type: "comment",
          author: active.job.profile || "developer",
          text: resultComment(report),
          run_id: active.status.runId,
        });
        active.leadRequest = {
          trigger: "developer_blocked",
          reason: report.reason ?? report.summary,
          failure: report.unblock ?? "",
        };
        active.settled = true;
        this.update(ticketId, active, { label: "Asking the lead", tool: null });
        return { ok: true, ticket: current, escalated: true };
      }
    }
    const ticket = this.db.recordAgentResult(active.status.runId, report, resultComment(report));
    active.settled = true;
    this.update(ticketId, active, { label: "Finishing", tool: null });
    // Let the reporting tool receive its receipt; tool_end/settled then stops the process.
    return { ok: true, ticket };
  }

  /** Current-run verification only; a successful command is not acceptance by itself. */
  recordVerification(ticketId: string, evidence: VerificationOutcome): boolean {
    const active = this.active.get(ticketId);
    if (!active) return false;
    if (
      evidence.outcome === "passed" &&
      !active.actions.some(
        (action) =>
          action.tool === "bash" &&
          action.state === "done" &&
          action.detail.includes(evidence.command.trim()),
      )
    ) {
      return false;
    }
    active.verification = evidence;
    return true;
  }

  reviewVerification(ticketId: string): VerificationOutcome | undefined {
    return this.active.get(ticketId)?.verification;
  }

  runStartedAt(ticketId: string): number | undefined {
    return this.active.get(ticketId)?.status.startedAt;
  }

  /** A status token only belongs to the one run it was minted for. */
  verifyStatusToken(ticketId: string, token: string): boolean {
    const expected = this.active.get(ticketId)?.statusToken;
    if (!expected || !token || expected.length !== token.length) return false;
    return timingSafeEqual(Buffer.from(expected), Buffer.from(token));
  }

  /** Deliver only when the current run belongs to the mentioned profile and its adapter accepts steering. */
  async sendMessage(
    ticketId: string,
    profile: string,
    text: string,
    commentId: string,
  ): Promise<boolean> {
    const active = this.active.get(ticketId);
    if (
      !active ||
      active.status.profile !== profile ||
      active.status.phase !== "running" ||
      active.cancelled ||
      active.settled ||
      !active.run.sendMessage
    )
      return false;
    try {
      const accepted = await active.run.sendMessage(text);
      if (accepted) {
        if (
          this.active.get(ticketId) === active &&
          active.status.phase === "running" &&
          !active.cancelled &&
          !active.settled
        ) {
          this.update(ticketId, active, { requestCommentId: commentId });
        }
      }
      return accepted;
    } catch {
      return false;
    }
  }

  activeIdentity(ticketId: string): { profile: string; runId: string } | null {
    const active = this.active.get(ticketId);
    return active
      ? { profile: active.status.profile ?? "agent", runId: active.status.runId }
      : null;
  }

  private tailOf(active: ActiveRun): string[] {
    const partial = outputLine(active.partial);
    return [...active.output, ...(partial ? [partial] : [])].slice(-TAIL_LINES);
  }

  private publishOutput(ticketId: string, active: ActiveRun): void {
    if (active.outputTimer) {
      clearTimeout(active.outputTimer);
      active.outputTimer = undefined;
    }
    this.update(ticketId, active, { tail: this.tailOf(active) });
  }

  private appendLine(ticketId: string, active: ActiveRun, line: string): void {
    const text = outputLine(line);
    if (!text) return;
    active.output.push(text);
    active.output = active.output.slice(-OUTPUT_LINES);
    this.publishOutput(ticketId, active);
  }

  private appendText(ticketId: string, active: ActiveRun, text: string): void {
    active.partial += text;
    const lines = active.partial.split("\n");
    // A file being printed without a newline must not grow without bound; the
    // part that matters is the end, which is what a terminal would show.
    active.partial = (lines.pop() ?? "").slice(-2000);
    for (const line of lines) {
      const clipped = outputLine(line);
      if (clipped) active.output.push(clipped);
    }
    active.output = active.output.slice(-OUTPUT_LINES);

    if (lines.length > 0) {
      this.publishOutput(ticketId, active);
      return;
    }
    if (active.outputTimer) return;
    active.outputTimer = setTimeout(() => {
      active.outputTimer = undefined;
      this.publishOutput(ticketId, active);
    }, OUTPUT_DELAY_MS);
  }

  private update(ticketId: string, active: ActiveRun, patch: Partial<RunStatus>): void {
    active.status = { ...active.status, ...patch };
    this.statuses.set(ticketId, active.status);
    this.onStatus(active.status);
  }

  /**
   * Send the total so far to the board and write it to the run row. The row
   * matters as much as the stream: reopening the ticket, or reloading the tab,
   * reads the stored row rather than replaying events it never saw.
   */
  private publishTokens(ticketId: string, runId: string, active: ActiveRun): void {
    active.tokenTimer = undefined;
    if (!active.tokens) return;
    this.db.updateAgentRunTokens(runId, active.tokens, active.tokens.cost);
    this.update(ticketId, active, { tokens: active.tokens });
  }

  /**
   * Commits and pull requests are facts the runtime can observe, so they land
   * in the timeline even if the agent forgot to say them in a comment.
   */
  private recordFacts(ticketId: string, facts: RunFacts, active: ActiveRun): void {
    for (const commit of facts.commits) {
      if (active.emittedCommits.has(commit.sha)) continue;
      active.emittedCommits.add(commit.sha);
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "git",
        text: `Committed ${commit.sha.slice(0, 7)} ${commit.subject} on ${
          facts.branch ?? "the ticket branch"
        }`,
      });
    }
    if (facts.prUrl && facts.prUrl !== active.emittedPrUrl) {
      active.emittedPrUrl = facts.prUrl;
      this.db.setPullRequest(ticketId, facts.prUrl);
      const text = `Pull request opened: ${facts.prUrl}`;
      // Run-local state resets on retries, resumes, and server restarts. The
      // timeline is the durable record of which PRs were already announced.
      const announced = this.db
        .listComments(ticketId)
        .some((comment) => comment.type === "system" && comment.text === text);
      if (!announced) {
        this.db.addComment({
          ticket_id: ticketId,
          type: "system",
          author: "github",
          text,
        });
      }
    }
  }

  private async captureFacts(
    ticketId: string,
    worktree: Worktree,
    active: ActiveRun,
  ): Promise<void> {
    // A conflict repair commits a merge, not the ticket's work: "Committed …"
    // and "Pull request opened …" would describe a PR that already existed.
    if (active.job.outsideStage) return;
    try {
      const facts = await captureRunFacts(worktree.path, active.startHead, this.ghCommand);
      this.recordFacts(ticketId, facts, active);
    } catch {
      // Facts are an observation, not a reason to fail the run.
    }
  }

  /** One poll at a time: an in-flight capture already describes the worktree. */
  private pollFacts(ticketId: string, worktree: Worktree, active: ActiveRun): Promise<void> {
    if (active.factsPoll) return active.factsPoll;
    active.factsPoll = this.captureFacts(ticketId, worktree, active).finally(() => {
      active.factsPoll = undefined;
    });
    return active.factsPoll;
  }

  /**
   * The run is over, so let any in-flight poll land and then read the worktree
   * once more: a commit made just before exit could predate that poll.
   */
  private async finalFacts(ticketId: string, worktree: Worktree, active: ActiveRun): Promise<void> {
    await active.factsPoll;
    await this.captureFacts(ticketId, worktree, active);
  }

  private finishRecord(
    runId: string,
    state: "completed" | "failed" | "cancelled" | "stalled",
    exitCode: number | null,
    gitStatus: string | null,
    gitDiff: string | null,
    error: string | null,
    tokens: { input: number; output: number; cost: number | null } | null = null,
  ): void {
    this.db.finishAgentRun(runId, {
      state,
      exit_code: exitCode,
      git_status: gitStatus,
      git_diff: gitDiff,
      error,
      input_tokens: tokens?.input ?? null,
      output_tokens: tokens?.output ?? null,
      cost: tokens?.cost ?? null,
    });
  }

  /**
   * Ask the separate manager pass whether this run's evidence argues for a
   * better standing instruction. Gated by deterministic waste signals so a
   * clean run costs nothing; the result is a note on the ticket, never a
   * workflow edit.
   */
  private reviewRun(
    ticketId: string,
    runId: string,
    state: RunStatus["phase"],
    attempt: number,
    actions: AgentAction[],
    durationMs: number,
    harness: string,
  ): void {
    if (!this.retro) return;
    // The trace keeps 12 rows; the full history is what shows repeated reads
    // and guard blocks, so the manager reads every call the run recorded.
    const details = wasteSignalDetails(actions, durationMs, this.db.listToolCalls(runId));
    if (details.length === 0) return;
    const signals = details.map((signal) => signal.text);
    const signalCauses = Object.fromEntries(details.map((signal) => [signal.text, signal.cause]));

    const record = this.db.latestAgentRun(ticketId);
    const workflow = record?.workflow ?? emptyWorkflow();
    void this.retro({
      ticketId,
      state,
      attempt,
      durationMs,
      actions,
      workflow,
      signals,
      signalCauses,
      harness,
    })
      .then((result) => {
        if (!result) return;
        const evidence = result.evidence.length > 0 ? result.evidence : signals;
        const offered = commentActionsFor(result, details);
        // The notes stay on the ticket whose run they came from. A queue on the
        // Workflows page stacked one near-identical rewrite per run; on the
        // ticket the person reads it beside the run and copies what helps.
        this.db.addComment({
          ticket_id: ticketId,
          type: "system",
          author: "manager",
          text: [
            "Manager notes on this run",
            "",
            "In Progress notes that would have avoided the waste:",
            "",
            result.notes,
            "",
            "Why:",
            ...evidence.map((line) => `- ${line}`),
          ].join("\n"),
          run_id: runId,
          ...(offered.fixPrompt || offered.issue ? { actions: offered } : {}),
        });
      })
      // A manager that fails is a missing note, not a failed run.
      .catch(() => {});
  }

  private async execute(
    ticketId: string,
    worktree: Worktree,
    runId: string,
    active: ActiveRun,
  ): Promise<void> {
    let exitCode: number | null = null;
    let stderr = "";
    let timedOut = false;
    let spawnError = false;
    let error: string | null = null;

    const factsTimer = setInterval(() => {
      void this.pollFacts(ticketId, worktree, active);
    }, this.factsPollMs);
    const watchdogTimer = active.watchdog
      ? setInterval(() => {
          void this.watchdogTick(ticketId, worktree, runId, active).catch(() => {});
        }, this.watchdog?.tickMs ?? WATCHDOG_TICK_MS)
      : undefined;

    try {
      for await (const event of active.run.events) {
        if (event.type === "tool_start") {
          if (active.executionPhase) {
            active.executionPhase = phaseForTool(active.executionPhase, event.tool, event.args);
          }
          // The label already says what is starting, so the tail stays output:
          // the assistant's prose and whatever the command prints.
          active.actions = startAction(active.actions, {
            tool: event.tool,
            label: event.label,
            detail: actionDetail(event.tool, event.args),
            callId: event.callId,
          });
          this.noteRepeat(active, event.tool, event.args);
          const id = active.actions.at(-1)?.id;
          if (id) {
            const args = event.args as { command?: unknown } | null;
            active.toolCalls.set(id, {
              output: "",
              tool: event.tool,
              detail: actionDetail(event.tool, event.args),
              path: actionPath(event.tool, event.args),
              startedAt: Date.now(),
              ...(event.tool === "bash" &&
              typeof args?.command === "string" &&
              args.command.length <= 3_000
                ? { command: stripWorktreeCd(args.command) }
                : {}),
            });
          }
          this.update(ticketId, active, {
            label: event.label,
            tool: event.tool,
            actions: active.actions,
            ...(active.executionPhase ? { executionPhase: active.executionPhase } : {}),
          });
        } else if (event.type === "tool_output") {
          // Only the failed row keeps this; the cap is the memory the run pays
          // for evidence it may never need.
          const id =
            event.callId ??
            active.actions.findLast(
              (action) => action.state === "running" && action.tool === event.tool,
            )?.id;
          const call = id ? active.toolCalls.get(id) : undefined;
          if (call) call.output = (call.output + event.text).slice(-MAX_ACTION_OUTPUT);
          this.appendText(ticketId, active, event.text);
        } else if (event.type === "tool_end") {
          if (active.executionPhase) {
            active.executionPhase = phaseForTool(active.executionPhase, "", {}, event.isError);
          }
          const id =
            event.callId ??
            active.actions.findLast(
              (action) => action.state === "running" && action.tool === event.tool,
            )?.id;
          const call = id ? active.toolCalls.get(id) : undefined;
          // A test run piped through tail exits 0 whatever the tests did; its
          // own summary is the outcome, so a failing piped run is a failed row.
          const piped = call?.command
            ? pipedEvidence(call.command, call.output, event.isError)
            : null;
          const callFailed = event.isError || piped?.outcome === "failed";
          active.actions = finishAction(active.actions, {
            isError: callFailed,
            output: call?.output,
            callId: id,
          });
          // The full history keeps every completed call, not just the trace's
          // tail. A refused bash command is still a call, marked as blocked.
          const endedAt = Date.now();
          this.db.recordToolCall({
            runId,
            tool: call?.tool ?? event.tool,
            detail: call?.detail ?? "",
            path: call?.path ?? null,
            state: callFailed ? "failed" : "done",
            blocked: event.isError && bashGuardBlockedReader(call?.output) !== null,
            startedAt: call?.startedAt ?? endedAt,
            endedAt,
            output: call?.output,
          });
          if (call?.command && id) {
            const currentTicket = this.db.getTicket(ticketId);
            // Only agent-reported verification consumes a worktree hash. The
            // current ticket's Verify list can change while the run is active.
            const canUseAgentEvidence =
              !active.cancelled &&
              !active.job.outsideStage &&
              active.job.profile === "developer" &&
              active.job.stage !== "review";
            const evidence: CommandEvidence = {
              id,
              command: call.command,
              outcome: callFailed ? "failed" : "passed",
              revision: null,
            };
            const isVerify = currentTicket?.verify.some((check) => {
              const command = stripWorktreeCd(check.command);
              return command === stripWorktreeCd(call.command!) || command === piped?.command;
            });
            if (canUseAgentEvidence && (!callFailed || isVerify)) {
              const pending = evidenceRevision(worktree.path);
              active.evidencePending = pending;
              try {
                evidence.revision = await pending;
              } finally {
                if (active.evidencePending === pending) active.evidencePending = undefined;
              }
            }
            // The filtered run also stands for the command under the filter, so
            // `pnpm test x | tail -15` that the summary shows passing satisfies
            // the Verify command `pnpm test x`.
            const recorded: CommandEvidence[] = piped
              ? [
                  evidence,
                  {
                    id: `${id}:unpiped`,
                    command: piped.command,
                    outcome: piped.outcome,
                    revision: evidence.revision,
                  },
                ]
              : [evidence];
            active.commandEvidence.push(...recorded);
            if (canUseAgentEvidence && currentTicket?.verify.length) {
              active.developerCommandEvidence.push(...recorded);
              active.developerCommandEvidence = active.developerCommandEvidence.slice(-64);
            }
            active.commandEvidence = active.commandEvidence.slice(-64);
            this.db.recordCommandEvidence(runId, active.commandEvidence);
          }
          if (id) active.toolCalls.delete(id);
          this.update(ticketId, active, {
            label: "Thinking",
            tool: null,
            actions: active.actions,
            ...(active.executionPhase ? { executionPhase: active.executionPhase } : {}),
          });
          const reported =
            event.tool === "report_result" ||
            (event.tool === "bash" && /\bzelio\s+ticket\s+report\b/.test(call?.command ?? ""));
          if (active.settled && !active.cancelled && reported) active.run.abort();
        } else if (event.type === "settled") {
          if (active.settled && !active.cancelled) active.run.abort();
        } else if (event.type === "text") {
          this.appendText(ticketId, active, event.text);
        } else if (event.type === "session") {
          this.db.setAgentRunSessionId(runId, event.id);
        } else if (event.type === "usage") {
          // The harness may report usage more than once per run; the run is the
          // sum of what it said, never a guess from the transcript.
          active.tokens = {
            input: (active.tokens?.input ?? 0) + event.input,
            output: (active.tokens?.output ?? 0) + event.output,
            // A harness that reports no price on one message must not erase the
            // prices it did report: silence is null, and null plus a number is
            // that number.
            cost:
              event.cost === null
                ? (active.tokens?.cost ?? null)
                : (active.tokens?.cost ?? 0) + event.cost,
          };
          // Publish on a timer instead of per message: one report is a turn,
          // not a number a person needs to see change mid-sentence.
          if (!active.tokenTimer) {
            active.tokenTimer = setTimeout(() => {
              this.publishTokens(ticketId, runId, active);
            }, this.tokenPublishMs);
          }
        } else if (event.type === "exit") {
          exitCode = event.code;
          stderr = event.stderr;
          timedOut = event.timedOut;
          spawnError = event.spawnError === true;
        }
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "the agent run failed";
    }

    clearInterval(factsTimer);
    if (watchdogTimer) clearInterval(watchdogTimer);
    // A look that answered "continue" leaves nothing else behind, so the run
    // says how often it was looked at; without this a watchdog that never ran
    // and one that approved every look read the same.
    if (active.watchdog && active.watchdog.looks.length > 0) {
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "watchdog",
        text: watchdogSummary(active.watchdog.looks),
        run_id: runId,
      });
    }
    if (active.tokenTimer) {
      clearTimeout(active.tokenTimer);
      active.tokenTimer = undefined;
    }
    let gitStatus: string | null = null;
    let gitDiff: string | null = null;
    try {
      const captured = await captureWorktree(worktree.path, active.startHead);
      gitStatus = captured.status;
      gitDiff = captured.diff;
    } catch (cause) {
      error ??= `could not capture the worktree diff: ${
        cause instanceof Error ? cause.message : "git failed"
      }`;
    }

    await this.finalFacts(ticketId, worktree, active);

    if (active.outputTimer) {
      clearTimeout(active.outputTimer);
      active.outputTimer = undefined;
    }
    const cancelled = active.cancelled;
    // A settled run is the agent saying it is done, so the SIGTERM that follows
    // is our own abort. Its exit code describes how we stopped pi, not how the
    // work went: a clean run would otherwise be recorded as `failed` with
    // "the agent exited with code 143".
    const stoppedByUs = active.settled || cancelled;
    const cleanExit = stoppedByUs || exitCode === null || exitCode === 0;
    const failed = !cancelled && (error !== null || timedOut || spawnError || !cleanExit);

    if (!cancelled && failed) {
      error ??= spawnError
        ? "the harness could not start"
        : timedOut
          ? "the agent timed out"
          : `the agent exited with code ${exitCode ?? "unknown"}`;
      const detail = tail(stderr);
      if (detail) error = `${error}: ${detail}`;
    }

    // The agent reports *before* it stops: the status route moves the ticket and
    // then settles the process. So a run that ends while its ticket still says
    // `in_progress` did not report, and the card keeps claiming a job nobody is
    // doing. The run says so instead of letting that pass, and the ticket is
    // left untouched: only the agent or a person moves it.
    // A run that ended without its ticket moving may still have finished its
    // work: the board runs the gate here for harnesses with no in-session hook.
    let gate: GateOutcome = { kind: "skip" };
    if (!cancelled && !failed && this.db.getTicket(ticketId)?.state === "in_progress") {
      gate = await this.completionGate(ticketId, runId, true);
    }
    // A request to the lead leaves the ticket In Progress while the lead reads
    // it; that is the board's own question, not a stall.
    const open = !cancelled && !failed && this.db.getTicket(ticketId)?.state === "in_progress";
    const stalled = open && !active.leadRequest;
    const attempt = active.status.attempt ?? 1;
    const job = active.job;
    // Recorded before the decision, so the breaker counts the failure that just
    // happened and not only the earlier ones. A comment run that opted out of
    // retries never inherits the ticket's original brief.
    const decision = stalled && job.retry !== false ? this.retryDecision(attempt) : "none";
    if (stalled) {
      const cause =
        gate.kind === "continue" ? `checks failed: ${gate.summary}` : stallReason(exitCode);
      error =
        decision === "hold"
          ? `${cause}; not retrying, because ${this.stalls.length} runs stalled recently and the harness looks unhealthy`
          : cause;
    }
    // Attempts are spent: a verified ticket goes to the lead before the person.
    if (decision === "escalate") {
      const current = this.db.getTicket(ticketId);
      if (current && this.canConsultLead(current)) {
        const failedAction = active.actions.findLast((action) => action.state === "failed");
        active.leadRequest = {
          trigger: "no_status",
          reason: error ?? stallReason(exitCode),
          failure: failedAction?.output ?? "",
        };
      }
    }

    const state = cancelled ? "cancelled" : failed ? "failed" : stalled ? "stalled" : "completed";
    this.finishRecord(runId, state, exitCode, gitStatus, gitDiff, error, active.tokens);
    this.active.delete(ticketId);

    // A retry starts before the finishing status is published, so the card never
    // blinks through "finished" and the allocator never sees a free slot and
    // hands it to another ticket. The next attempt owns the status line from
    // here; if it cannot start, the stall is published below.
    if (decision === "retry") {
      const failedAction = active.actions.findLast((action) => action.state === "failed");
      const summary = [
        error ?? stallReason(exitCode),
        failedAction
          ? `Last failed tool: ${failedAction.detail}. ${failedAction.output ?? ""}`
          : "",
        gate.kind === "continue" ? gate.prompt : "",
        "Worktree and commits are preserved.",
      ]
        .filter(Boolean)
        .join(" ");
      if (
        await this.retryNow(ticketId, worktree, attempt, job, {
          comment: `Attempt ${attempt} of ${this.retry.maxAttempts} ended without an accepted status. Observed outcome: ${summary}`,
          wip: `wip: attempt ${attempt} ended without reporting`,
        })
      )
        return;
    }

    const label = cancelled
      ? "Run cancelled"
      : failed
        ? "Run failed"
        : active.leadRequest
          ? "Asking the lead"
          : stalled
            ? "No status reported"
            : "Run finished";
    const final: RunStatus = {
      ...active.status,
      label,
      tool: null,
      endedAt: Date.now(),
      phase: cancelled ? "cancelled" : failed ? "failed" : stalled ? "stalled" : "done",
      // A call that was still live when the process ended did not finish; the
      // row says how the run ended instead of staying a spinner forever.
      actions: closeActions(
        active.actions,
        cancelled ? "cancelled" : failed || stalled ? "failed" : "done",
        Date.now(),
        error ?? undefined,
      ),
      error,
      tokens: active.tokens ?? undefined,
    };
    this.statuses.set(ticketId, final);
    this.onStatus(final);
    // The run is over and its trace is final. Anything waiting on this ticket's
    // run — a conflict repair reconciling its own outcome — is told now.
    this.wakeSettleWaiters(ticketId, final);

    // The run is over, so the manager pass can read its trail without holding
    // the slot or the card. It never blocks the finish and never moves a card.
    // A conflict repair is not In Progress work, so it proposes nothing there.
    if (!active.job.outsideStage) {
      this.reviewRun(
        ticketId,
        runId,
        final.phase,
        attempt,
        final.actions ?? [],
        Math.max(0, (final.endedAt ?? Date.now()) - active.status.startedAt),
        active.command,
      );
    }

    if (decision === "escalate" && !active.leadRequest) this.escalate(ticketId, attempt);
    if (active.leadRequest) void this.runLead(ticketId, worktree, active, active.leadRequest);
  }

  /**
   * Retry, escalate, or leave the card with its stall badge. The numbers live in
   * §21 of the design notes: two attempts per ticket, and the breaker shuts
   * retrying down after three stalls in ten minutes.
   */
  private retryDecision(attempt: number): "retry" | "escalate" | "hold" {
    const now = Date.now();
    const cutoff = now - this.retry.breakerWindowMs;
    while (this.stalls.length > 0 && (this.stalls[0] ?? now) < cutoff) this.stalls.shift();
    this.stalls.push(now);

    if (attempt >= this.retry.maxAttempts) return "escalate";
    // A downed provider or a dead key fails every ticket the same way. Retrying
    // past that pays twice for the same outage, so the board stops and says so.
    return this.stalls.length >= this.retry.breakerStalls ? "hold" : "retry";
  }

  /**
   * The retry itself: commit what the failed attempt left behind, say so on the
   * timeline, then start again in the same worktree. Work is never lost to a
   * retry, and the attempt is never invisible.
   */
  private async retryNow(
    ticketId: string,
    worktree: Worktree,
    attempt: number,
    job: RunJob | undefined,
    notice: { comment: string; wip: string } = {
      comment: `Attempt ${attempt} of ${this.retry.maxAttempts} ended without reporting a status. Retrying in the same worktree.`,
      wip: `wip: attempt ${attempt} ended without reporting`,
    },
  ): Promise<boolean> {
    this.db.addComment({
      ticket_id: ticketId,
      type: "system",
      author: "zelio",
      text: notice.comment,
    });

    await commitAttempt(worktree.path, notice.wip);

    // The person may have moved or cancelled the card while the attempt was
    // settling. A retry never overrules them.
    const ticket = this.db.getTicket(ticketId);
    if (!ticket || ticket.state !== "in_progress" || this.active.has(ticketId)) return false;

    try {
      if (job?.source === "comment") {
        // Keep the original task and add a factual lifecycle handoff: a fresh
        // comment turn must not have to rediscover why its predecessor ended.
        await this.begin(ticket, worktree, attempt + 1, {
          ...job,
          // The earlier attempt may have made the change before it stalled.
          expectsChange: false,
          prompt: `${job.prompt}\n\n## Recovery handoff\n${notice.comment}\nContinue the original goal, acceptance, constraints, and authorizations above; inspect the previous run's output/trace, identify what remains, and do not repeat completed work without a reason.${notice.comment.includes("interrupted by a server restart") ? " The process was interrupted by a server restart; resume is unavailable or exhausted, so continue in this same worktree without claiming the work was lost." : " This was a normal turn completion without an accepted status report, not a process interruption."}`,
        });
      } else {
        // Rebuild the same authoritative brief and add the observed lifecycle
        // failure. A fresh session cannot see the prior conversation or trace.
        const retryPrompt = buildTicketPrompt(
          ticket,
          { number: attempt + 1, of: this.retry.maxAttempts },
          this.db.listComments(ticketId),
          absoluteAttachments(this.repoRoot, ticket.attachments),
        );
        await this.begin(ticket, worktree, attempt + 1, {
          prompt: `${retryPrompt}\n\n## Recovery handoff\n${notice.comment}\nInspect the preserved work and run only checks that remain necessary.`,
          profile: job?.profile ?? ticket.profile ?? "developer",
          retry: true,
          source: "ticket",
          command: job?.command,
          systemPrompt: job?.systemPrompt,
        });
      }
      return true;
    } catch {
      // The slot went somewhere else in the meantime; the stall badge stands.
      return false;
    }
  }

  private leadConsults(ticketId: string): number {
    return this.db.listComments(ticketId).filter((comment) => comment.author === "lead").length;
  }

  private canConsultLead(ticket: Ticket): boolean {
    return (
      !!this.lead && ticket.verify.length > 0 && this.leadConsults(ticket.id) < MAX_LEAD_CONSULTS
    );
  }

  /** Said ahead of a block or an escalation once a verified ticket has used up its lead consults. */
  private leadLimitNote(ticket: Ticket): string {
    return this.lead &&
      ticket.verify.length > 0 &&
      this.leadConsults(ticket.id) >= MAX_LEAD_CONSULTS
      ? `The lead already intervened ${MAX_LEAD_CONSULTS} times. `
      : "";
  }

  /**
   * One read-only consult of the lead, after the run has ended. The ticket stays
   * In Progress with no process behind it until the answer is applied here. This
   * never throws: an unanswered or broken consult blocks the ticket as before.
   */
  private async runLead(
    ticketId: string,
    worktree: Worktree,
    active: ActiveRun,
    request: LeadRequest,
  ): Promise<void> {
    const lead = this.lead;
    const current = this.db.getTicket(ticketId);
    if (!lead || !current || current.state !== "in_progress" || this.active.has(ticketId)) return;
    try {
      const failedCall = this.db
        .listToolCalls(active.status.runId)
        .findLast((call) => call.tool === "bash" && call.state === "failed" && call.output?.trim());
      const captured = failedCall?.output
        ? `Latest failed developer command: ${failedCall.detail}\nCaptured output (tail):\n${failedCall.output.slice(-3000)}`
        : "";
      const failure = [request.failure.slice(-3000), captured].filter(Boolean).join("\n\n");
      const enrichedRequest = { ...request, failure };
      const consult = this.leadConsults(ticketId) + 1;
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "zelio",
        text: `Asking the lead to look (consult ${consult} of ${MAX_LEAD_CONSULTS}): ${request.reason}`,
      });

      let decision: LeadDecision | null = null;
      let problem: string | null = null;
      let attempt = "";
      try {
        const input: LeadInput = {
          ticketId,
          title: current.title,
          goal: current.goal,
          outOfScope: current.out_of_scope,
          acceptance: current.acceptance,
          likelyFiles: [...current.likely_files],
          context: [...(current.context ?? [])],
          verify: current.verify,
          trigger: request.trigger,
          reason: request.reason,
          failure,
          onAttempt: (text) => {
            attempt = text.slice(-3000);
          },
          diff: await ticketDiff(worktree.path),
          actions: [
            ...active.actions
              .slice(-25)
              .map(
                (action) =>
                  `[${action.state === "failed" ? "FAILED" : action.state}] ${action.detail}`,
              ),
            ...active.developerCommandEvidence.slice(-10).map((item, index, items) => {
              const previous = items[index - 1];
              const change =
                !item.revision || !previous?.revision
                  ? "worktree comparison unavailable"
                  : item.revision === previous.revision
                    ? "worktree unchanged since previous command"
                    : "worktree changed since previous command";
              return `[developer ${item.outcome}; ${change}] ${item.command}`;
            }),
          ],
          consult,
          earlier: this.db
            .listComments(ticketId)
            .filter((comment) => comment.author === "lead")
            .map((comment) => comment.text),
          watchdog: this.watchdogSteers(ticketId),
          worktreePath: worktree.path,
        };
        decision = await lead(input);
      } catch (cause) {
        problem = cause instanceof Error ? cause.message : String(cause);
      }

      const live = this.db.getTicket(ticketId);
      if (!live || live.state !== "in_progress" || this.active.has(ticketId)) {
        this.db.addComment({
          ticket_id: ticketId,
          type: "system",
          author: "zelio",
          text: "The lead answered after the ticket moved; its answer was not applied.",
        });
        return;
      }

      if (!decision) {
        this.blockForLead(
          ticketId,
          enrichedRequest,
          [
            problem === null ? null : `The lead failed: ${problem}`,
            attempt ? `Lead attempt (tail):\n${attempt}` : "",
          ]
            .filter(Boolean)
            .join("\n\n") || null,
        );
        return;
      }
      try {
        await this.applyLead(ticketId, worktree, decision);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        this.blockForLead(
          ticketId,
          enrichedRequest,
          `The lead's answer could not be applied: ${message}`,
        );
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "zelio",
        text: `The board could not consult the lead: ${message}`,
      });
    }
  }

  private async applyLead(
    ticketId: string,
    worktree: Worktree,
    decision: LeadDecision,
  ): Promise<void> {
    if (decision.decision === "guide") {
      this.db.addComment({
        ticket_id: ticketId,
        type: "decision",
        author: "lead",
        text: `Lead guidance:\n\n${decision.guidance}`,
      });
      const ticket = this.db.getTicket(ticketId);
      if (ticket) await this.restartWithLead(ticket, worktree, decision.guidance, true);
      return;
    }

    if (decision.decision === "revise") {
      const updated = this.db.updateSpec(ticketId, {
        ...(decision.verify ? { verify: decision.verify } : {}),
        ...(decision.acceptance ? { acceptance: decision.acceptance } : {}),
      });
      if (!updated) return;
      const changed = [decision.verify ? "verify" : "", decision.acceptance ? "acceptance" : ""]
        .filter(Boolean)
        .join(" and ");
      const verify = decision.verify
        ? `\n\nVerify:\n${decision.verify.map((check) => `- ${check.label}: ${check.command}`).join("\n")}`
        : "";
      const acceptance = decision.acceptance ? `\n\nAcceptance:\n${decision.acceptance}` : "";
      this.db.addComment({
        ticket_id: ticketId,
        type: "decision",
        author: "lead",
        text: `Lead revised the ticket (${changed}):\n\n${decision.guidance}${verify}${acceptance}`,
      });
      // The ticket was wrong, not the work: the restart may have nothing to change.
      await this.restartWithLead(updated, worktree, decision.guidance, false);
      return;
    }

    const options = decision.options.map((option, index) => `${index + 1}) ${option}`);
    this.db.transition(ticketId, "blocked", {
      blocker_kind: "needs_human",
      blocker_reason: decision.question,
      blocker_unblock: `Reply with one of: ${options.join("; ")} — then mention @developer.`,
    });
    this.db.addComment({
      ticket_id: ticketId,
      type: "blocker",
      author: "lead",
      blocker_kind: "needs_human",
      text: [decision.question, options.join("\n")].join("\n\n"),
    });
  }

  /** The lead could not decide: the ticket blocks with the reason it was asked about. */
  private blockForLead(ticketId: string, request: LeadRequest, note: string | null): void {
    this.db.transition(ticketId, "blocked", {
      blocker_kind: "decision",
      blocker_reason: request.reason,
      blocker_unblock:
        "The lead could not decide. Fix the failing check or answer the developer's question, then mention @developer to continue.",
    });
    const text = [
      `The lead could not decide. ${request.reason}${request.failure ? `\n\n${request.failure}` : ""}`,
      note,
    ]
      .filter(Boolean)
      .join("\n\n");
    this.db.addComment({ ticket_id: ticketId, type: "blocker", author: "zelio", text });
  }

  /** The developer again, from the start, with the lead's guidance added to the brief. */
  private async restartWithLead(
    ticket: Ticket,
    worktree: Worktree,
    guidance: string,
    expectsChange: boolean,
  ): Promise<void> {
    try {
      await this.begin(ticket, worktree, 1, {
        prompt: `${buildTicketPrompt(
          ticket,
          { number: 1, of: this.retry.maxAttempts },
          this.db.listComments(ticket.id),
          absoluteAttachments(this.repoRoot, ticket.attachments),
        )}\n\n## Guidance from the lead\n\n${guidance}`,
        profile: ticket.profile ?? "developer",
        label: "Following the lead",
        retry: true,
        source: "ticket",
        expectsChange,
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.db.addComment({
        ticket_id: ticket.id,
        type: "system",
        author: "zelio",
        text: `Could not restart the developer: ${message}`,
      });
      this.db.transition(ticket.id, "blocked", {
        blocker_kind: "decision",
        blocker_reason: "the developer could not be restarted with the lead's guidance",
        blocker_unblock: "Check the server log, then mention @developer to continue.",
      });
    }
  }

  /** Exhaustion is an execution stall, not an agent-declared human blocker. */
  private escalate(ticketId: string, attempt: number): void {
    const ticket = this.db.getTicket(ticketId);
    if (!ticket || ticket.state !== "in_progress") return;

    const reason = `the agent ended ${attempt} ${attempt === 1 ? "time" : "times"} without reporting a status`;
    const unblock =
      "The ticket worktree is preserved with any work and commits already there. Inspect the latest run's finish reporting and trace to diagnose the execution failure, then resume the ticket and continue its original acceptance criteria. Missing status does not establish a scope problem.";

    this.db.addComment({
      ticket_id: ticketId,
      type: "system",
      author: "zelio",
      text: `${this.leadLimitNote(ticket)}Execution needs attention: ${reason}. ${unblock} Mention @developer to continue the preserved work.`,
    });
  }
}
