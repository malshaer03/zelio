import { randomBytes, timingSafeEqual } from "node:crypto";

import type { Ticket, ZelioDb } from "../db/db.js";
import { captureRunFacts, captureWorktree, worktreeHead, type RunFacts } from "./diff.js";
import { buildTicketPrompt } from "./prompt.js";
import type { AgentRun, AgentRuntime, RunStatus } from "./types.js";
import type { Worktree } from "./worktree.js";

export class RunAlreadyActiveError extends Error {
  constructor(ticketId: string) {
    super(`${ticketId} is already running`);
    this.name = "RunAlreadyActiveError";
  }
}

interface ActiveRun {
  run: AgentRun;
  status: RunStatus;
  statusToken: string;
  startHead: string | null;
  cancelled: boolean;
  settled: boolean;
}

const tail = (value: string): string =>
  value.trim().split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 500);

/**
 * Owns the in-flight ticket processes and their live status. It does not move
 * tickets: a finished run leaves the card where it is until the agent says what
 * happened through the status contract.
 */
export class RunManager {
  private readonly active = new Map<string, ActiveRun>();
  private readonly statuses = new Map<string, RunStatus>();

  constructor(
    private readonly db: ZelioDb,
    private readonly runtime: AgentRuntime,
    private readonly onStatus: (status: RunStatus) => void,
    private readonly statusBaseUrl: string,
    private readonly agentPath?: string,
    private readonly ghCommand = "gh",
  ) {}

  isRunning(ticketId: string): boolean {
    return this.active.has(ticketId);
  }

  runningCount(): number {
    return this.active.size;
  }

  /** Every run this server knows about, active or just finished. */
  listStatuses(): RunStatus[] {
    return [...this.statuses.values()];
  }

  start(ticket: Ticket, worktree: Worktree): RunStatus {
    if (this.active.has(ticket.id)) throw new RunAlreadyActiveError(ticket.id);

    const record = this.db.startAgentRun(ticket.id);
    const statusToken = randomBytes(24).toString("hex");
    const status: RunStatus = {
      ticketId: ticket.id,
      runId: record.id,
      label: "Starting",
      tool: null,
      startedAt: Date.now(),
      phase: "running",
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
      run = this.runtime.spawn(worktree.path, buildTicketPrompt(ticket), { env });
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : "the agent could not start";
      this.finishRecord(record.id, "failed", null, null, null, error);
      const failed: RunStatus = { ...status, label: "Run failed", phase: "failed", error };
      this.statuses.set(ticket.id, failed);
      this.onStatus(failed);
      return failed;
    }

    const active: ActiveRun = {
      run,
      status,
      statusToken,
      startHead: worktreeHead(worktree.path),
      cancelled: false,
      settled: false,
    };
    this.active.set(ticket.id, active);
    this.statuses.set(ticket.id, status);
    this.onStatus(status);
    void this.execute(ticket.id, worktree, record.id, active);
    return status;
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

  /** A status token only belongs to the one run it was minted for. */
  verifyStatusToken(ticketId: string, token: string): boolean {
    const expected = this.active.get(ticketId)?.statusToken;
    if (!expected || !token || expected.length !== token.length) return false;
    return timingSafeEqual(Buffer.from(expected), Buffer.from(token));
  }

  private update(ticketId: string, active: ActiveRun, patch: Partial<RunStatus>): void {
    active.status = { ...active.status, ...patch };
    this.statuses.set(ticketId, active.status);
    this.onStatus(active.status);
  }

  /**
   * Commits and pull requests are facts the runtime can observe, so they land
   * in the timeline even if the agent forgot to say them in a comment.
   */
  private recordFacts(ticketId: string, facts: RunFacts): void {
    if (facts.commits.length > 0) {
      const lines = facts.commits.map((commit) => `${commit.sha.slice(0, 7)} ${commit.subject}`);
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "git",
        text: `Committed ${facts.commits.length} change${
          facts.commits.length === 1 ? "" : "s"
        } on ${facts.branch ?? "the ticket branch"}:\n${lines.join("\n")}`,
      });
    }
    if (facts.prUrl) {
      this.db.addComment({
        ticket_id: ticketId,
        type: "system",
        author: "github",
        text: `Pull request opened: ${facts.prUrl}`,
      });
    }
  }

  private finishRecord(
    runId: string,
    state: "completed" | "failed" | "cancelled",
    exitCode: number | null,
    gitStatus: string | null,
    gitDiff: string | null,
    error: string | null,
  ): void {
    this.db.finishAgentRun(runId, {
      state,
      exit_code: exitCode,
      git_status: gitStatus,
      git_diff: gitDiff,
      error,
    });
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
    let error: string | null = null;

    try {
      for await (const event of active.run.events) {
        if (event.type === "tool_start") {
          this.update(ticketId, active, { label: event.label, tool: event.tool });
        } else if (event.type === "tool_end") {
          this.update(ticketId, active, { label: "Thinking", tool: null });
        } else if (event.type === "exit") {
          exitCode = event.code;
          stderr = event.stderr;
          timedOut = event.timedOut;
        }
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "the agent run failed";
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

    const facts = await captureRunFacts(worktree.path, active.startHead, this.ghCommand);
    this.recordFacts(ticketId, facts);

    const cancelled = active.cancelled;
    const failed =
      !cancelled && (error !== null || timedOut || (exitCode !== null && exitCode !== 0));
    const state = cancelled ? "cancelled" : failed ? "failed" : "completed";

    if (!cancelled && failed) {
      error ??= timedOut
        ? "the agent timed out"
        : `the agent exited with code ${exitCode ?? "unknown"}`;
      const detail = tail(stderr);
      if (detail) error = `${error}: ${detail}`;
    }

    this.finishRecord(runId, state, exitCode, gitStatus, gitDiff, error);
    this.active.delete(ticketId);

    const label = cancelled ? "Run cancelled" : failed ? "Run failed" : "Run finished";
    const final: RunStatus = {
      ...active.status,
      label,
      tool: null,
      phase: cancelled ? "cancelled" : failed ? "failed" : "done",
      error,
    };
    this.statuses.set(ticketId, final);
    this.onStatus(final);
  }
}
