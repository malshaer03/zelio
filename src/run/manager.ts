import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { absoluteAttachments } from "../attachments.js";
import type { AgentRunRecord, Ticket, ZelioDb } from "../db/db.js";
import {
  actionDetail,
  closeActions,
  finishAction,
  MAX_ACTION_OUTPUT,
  startAction,
} from "./actions.js";
import {
  captureRunFacts,
  captureWorktree,
  commitAttempt,
  worktreeHead,
  type RunFacts,
} from "./diff.js";
import {
  buildTicketPrompt,
  CODING_AGENT_PROMPT,
  RESUME_PROMPT,
  withExtraInstructions,
} from "./prompt.js";
import { readRepoInstructions } from "../repo/instructions.js";
import { buildDeveloperContextPack } from "./context.js";
import type { HarnessDefaults } from "./harness-runtime.js";
import { profileFor } from "./profiles.js";
import { wasteSignals, type RetroReviewer } from "./retro.js";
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
  /** The original task retained while `prompt` is a short continuation instruction. */
  originalPrompt?: string;
  /** A ticket retry rebuilds its prompt; a comment retry keeps the same ask. */
  source?: "ticket" | "comment" | "conflict";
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
}

interface ActiveRun {
  run: AgentRun;
  job: RunJob;
  /** The harness this run actually launched, for the retro gate. */
  command: string;
  status: RunStatus;
  statusToken: string;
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
  toolCalls: Map<string, { output: string; command?: string }>;
  commandEvidence: CommandEvidence[];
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

const CONTINUATION_PROMPT = `Your last turn ended without an accepted ticket status. This is the same run, session, worktree, and branch. Continue the original ticket and its acceptance criteria from the work already done; do not restart inspection or repeat passing checks on unchanged code.

A summary, partial commit, or pull request is not completion. Finish the remaining implementation and required verification, then use report_result with the required evidence, limitations, and any previously agreed later assurance gates. Do not stop because work remains or ask to split the ticket; the planner owns decomposition. Report Blocked only for a concrete obstacle preventing further safe progress that requires an external resource, human decision, or resolution of a safety/explicit-constraint conflict. Name that obstacle and the specific unblock condition. Never claim Review for incomplete or unverified acceptance.`;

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
        this.start(ticket, worktree, latest.attempt, {
          prompt: RESUME_PROMPT,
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
            prompt: latest.job_prompt ?? RESUME_PROMPT,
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

  start(ticket: Ticket, worktree: Worktree, attempt = 1, job?: RunJob): RunStatus {
    if (this.active.has(ticket.id)) throw new RunAlreadyActiveError(ticket.id);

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
    const command = resolvedJob.command?.trim() || profile.harness.trim() || defaults.harness;
    const model = profile.model.trim() || (command === defaults.harness ? defaults.model : "");
    // A pi run can seed its own session id before the process starts. Codex
    // returns a thread id instead, so its row stays open until that arrives.
    const seedId = !this.runtime.sessionIdFromHarness?.(command);

    // The workflow belongs to the stage, not to the ticket. Every writer run in
    // In Progress gets it: a first start, a retry, an unblock, a send-back, and
    // a mention. A reviewer reads the Review column's instructions, which is a
    // different list: no checks, and board rules that forbid editing. A conflict
    // repair started from Review is neither, and takes no workflow.
    const stage: WorkflowStage = resolvedJob.stage ?? "in_progress";
    const takesWorkflow = !resolvedJob.outsideStage && (profile.touchesRepo || stage === "review");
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
      source: resolvedJob.source,
      prompt: resolvedJob.originalPrompt ?? resolvedJob.prompt,
      systemPrompt: resolvedJob.systemPrompt ?? null,
      seedId,
    });
    const statusToken = randomBytes(24).toString("hex");
    const basePrompt = resolvedJob.systemPrompt ?? CODING_AGENT_PROMPT;
    // Empty extra prompt must leave the prompt untouched, including "undefined"
    // so the runtime applies its own default exactly as before.
    const profilePrompt = profile.extraPrompt.trim()
      ? withExtraInstructions(basePrompt, profile.extraPrompt)
      : resolvedJob.systemPrompt;
    // The repository's own AGENTS.md/CLAUDE.md comes before the workflow: it is
    // the person's standing word on this repo, and it is read at run time, so a
    // change to it takes effect on the next run without touching the board.
    const instructions = profile.touchesRepo
      ? readRepoInstructions(this.repoRoot)
      : { files: [], text: "" };
    // The workflow section goes last: it closes by restating the board rules no
    // standing instruction may override, so it has to be the final thing the run
    // reads. With nothing configured it is a no-op and the prompt is untouched.
    const systemPrompt =
      hasWorkflow(workflow) || instructions.text
        ? buildRunSystemPrompt(profilePrompt ?? CODING_AGENT_PROMPT, stage, workflow, instructions)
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
          ? `${resolvedJob.prompt}\n\n${buildDeveloperContextPack(worktree.path, ticket)}`
          : resolvedJob.prompt;
      run = this.runtime.spawn(worktree.path, prompt, {
        env,
        thinking: ticket.thinking ?? profile.thinking,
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
      worktreePath: worktree.path,
      tokens: null,
      ...(resolvedJob.profile === "developer" ? { executionPhase: "inspect" as const } : {}),
    };
    if (active.commandEvidence.length)
      this.db.recordCommandEvidence(record.id, active.commandEvidence);
    this.active.set(ticket.id, active);
    this.statuses.set(ticket.id, status);
    this.onStatus(status);
    void this.execute(ticket.id, worktree, record.id, active);
    return status;
  }

  private continuationPrompt(ticketId: string, runId: string): string | undefined {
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

  cancel(ticketId: string): boolean {
    const active = this.active.get(ticketId);
    if (!active) return false;
    active.cancelled = true;
    this.update(ticketId, active, { label: "Cancelling", tool: null });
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
  ): Promise<{ ok: true; ticket: Ticket } | { ok: false; error: string }> {
    const active = this.active.get(ticketId);
    if (!active || active.cancelled || active.job.outsideStage || active.job.stage === "review") {
      return { ok: false, error: "no writable ticket run is accepting results" };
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
   * clean run costs nothing; the result is a proposal, never a workflow edit.
   */
  private reviewRun(
    ticketId: string,
    state: RunStatus["phase"],
    attempt: number,
    actions: AgentAction[],
    durationMs: number,
    harness: string,
  ): void {
    if (!this.retro) return;
    const signals = wasteSignals(actions, durationMs);
    if (signals.length === 0) return;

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
      harness,
    })
      .then((result) => {
        if (!result) return;
        const evidence = result.evidence.length > 0 ? result.evidence : signals;
        const suggestion = this.db.addWorkflowSuggestion({
          stage: record?.workflow_stage ?? "in_progress",
          ticket_id: ticketId,
          evidence,
          notes: result.notes,
        });
        // The suggestion lives beside the workflow, but the person meets it
        // where they review the run. The comment is the pointer; applying still
        // happens in Workflows, so a system message cannot rewrite config.
        if (suggestion) {
          this.db.addComment({
            ticket_id: ticketId,
            type: "system",
            author: "manager",
            text: [
              "Workflow suggestion for In Progress",
              "",
              result.notes,
              "",
              "Why:",
              ...evidence.map((line) => `- ${line}`),
              "",
              "Apply or dismiss it in Workflows.",
            ].join("\n"),
          });
        }
      })
      // A manager that fails is a missing suggestion, not a failed run.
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
          const id = active.actions.at(-1)?.id;
          if (id) {
            const args = event.args as { command?: unknown } | null;
            active.toolCalls.set(id, {
              output: "",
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
          active.actions = finishAction(active.actions, {
            isError: event.isError,
            output: call?.output,
            callId: id,
          });
          if (call?.command && id) {
            active.commandEvidence.push({
              id,
              command: call.command,
              outcome: event.isError ? "failed" : "passed",
              revision: event.isError ? null : await evidenceRevision(worktree.path),
            });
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
    const stalled = !cancelled && !failed && this.db.getTicket(ticketId)?.state === "in_progress";
    const attempt = active.status.attempt ?? 1;
    const job = active.job;
    // Recorded before the decision, so the breaker counts the failure that just
    // happened and not only the earlier ones. A comment run that opted out of
    // retries never inherits the ticket's original brief.
    const decision = stalled && job.retry !== false ? this.retryDecision(attempt) : "none";
    if (stalled) {
      error =
        decision === "hold"
          ? `${stallReason(exitCode)}; not retrying, because ${this.stalls.length} runs stalled recently and the harness looks unhealthy`
          : stallReason(exitCode);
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
        final.phase,
        attempt,
        final.actions ?? [],
        Math.max(0, (final.endedAt ?? Date.now()) - active.status.startedAt),
        active.command,
      );
    }

    if (decision === "escalate") this.escalate(ticketId, attempt);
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
        this.start(ticket, worktree, attempt + 1, {
          ...job,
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
        this.start(ticket, worktree, attempt + 1, {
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
      text: `Execution needs attention: ${reason}. ${unblock} Mention @developer to continue the preserved work.`,
    });
  }
}
