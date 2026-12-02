import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import type { Ticket, ZelioDb } from "../db/db.js";
import { readMergeCommit, worktreeHead } from "./diff.js";
import type { AgentAction, RunStatus } from "./types.js";
import { retireWorktree, worktreePath } from "./worktree.js";

/**
 * A review card is waiting on something that happens outside Zelio: the pull
 * request on GitHub. So the board reads that one fact back, and reconciles the
 * card with it — `review` is only true while a diff is actually waiting.
 *
 * The outcomes:
 *
 * - **merged** — `done`, the checkout and its branch go, locally and on
 *   `origin`. The card stops pretending the ticket is still someone's job
 *   without a person clicking.
 * - **closed without merging** — the work is not landing, so the card is deleted
 *   rather than parked, and its checkout and branch go with it. There is no diff
 *   to review and no merge to approve, and leaving it would fill the review
 *   column with cards that can never leave it.
 *
 * This is a read-only observer. It asks `gh` about the ticket's recorded PR, and
 * only the facts it needs come back. It never merges, never pushes the ticket's
 * work, and never touches the local base branch. The close it writes is the
 * card's ending and the retirement of the checkout and branch that went with it.
 *
 * The one outcome that runs anything is a pull request that no longer merges
 * into main: that conflict is work the board can hand to an agent in the
 * ticket's own worktree. It
 * starts one run per main commit, records what happened from the run's own
 * trace, and leaves the card in Review either way. It never rebases, never
 * force-pushes, and never merges the pull request itself.
 */

const exec = promisify(execFile);
const GH_TIMEOUT_MS = 10_000;

/** How often a board in the background checks its review column. */
export const MERGE_POLL_MS = 5_000;

export type PullRequestState = "OPEN" | "CLOSED" | "MERGED";

export interface PullRequest {
  state: PullRequestState;
  url: string | null;
  /** GitHub's answer to "does this still merge?"; null when it did not say. */
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN" | null;
  /** The coarser status GitHub gives alongside `mergeable`. */
  mergeStateStatus: string | null;
  /** The base commit the answer was computed against, so one attempt is enough. */
  baseRefOid: string | null;
  /** The head commit GitHub saw, so the board can name what it is repairing. */
  headRefOid: string | null;
}

const STATES = new Set(["OPEN", "CLOSED", "MERGED"]);

/** A `gh` field that may be absent; an empty string is the same as missing. */
const asText = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

/**
 * What `gh` thinks of the recorded pull request. Everything that is not a
 * clean answer — no `gh`, no login, no network, no PR, output that does not
 * parse — becomes `null`: an observation that could not be made is not an
 * error the person needs to see.
 *
 * `mergedAt` outranks `state`. GitHub has been seen reporting `CLOSED` for a
 * moment around a merge; a PR with a merge timestamp is merged, whatever the
 * state says, and this watcher must never delete work that landed.
 */
export async function readPullRequest(
  path: string,
  prUrl: string,
  ghCommand = "gh",
): Promise<PullRequest | null> {
  // Never let an empty value or a branch name select the checkout's PR.
  if (!/^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/[1-9]\d*\/?$/.test(prUrl)) return null;
  try {
    const { stdout } = await exec(
      ghCommand,
      [
        "pr",
        "view",
        prUrl,
        "--json",
        "state,url,mergedAt,mergeable,mergeStateStatus,baseRefOid,headRefOid",
      ],
      {
        cwd: path,
        timeout: GH_TIMEOUT_MS,
      },
    );
    const parsed = JSON.parse(String(stdout)) as {
      state?: unknown;
      url?: unknown;
      mergedAt?: unknown;
      mergeable?: unknown;
      mergeStateStatus?: unknown;
      baseRefOid?: unknown;
      headRefOid?: unknown;
    };
    const mergedAt =
      typeof parsed.mergedAt === "string" && parsed.mergedAt ? parsed.mergedAt : null;
    const reported = typeof parsed.state === "string" ? parsed.state.toUpperCase() : "";
    const state = mergedAt ? "MERGED" : reported;
    if (!STATES.has(state)) return null;
    const mergeable =
      parsed.mergeable === "MERGEABLE" ||
      parsed.mergeable === "CONFLICTING" ||
      parsed.mergeable === "UNKNOWN"
        ? parsed.mergeable
        : null;
    return {
      state: state as PullRequestState,
      url: asText(parsed.url),
      mergeable,
      mergeStateStatus: asText(parsed.mergeStateStatus),
      baseRefOid: asText(parsed.baseRefOid),
      headRefOid: asText(parsed.headRefOid),
    };
  } catch {
    return null;
  }
}

/**
 * GitHub says a conflict two ways; either is enough to hand the branch to an
 * agent. `UNKNOWN` is not a conflict: it means GitHub has not computed the
 * answer yet, and starting a run on a guess would spend a ticket's time on a
 * problem that may not exist.
 */
export function hasMergeConflict(pr: PullRequest): boolean {
  return pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY";
}

/** What the board knows when it hands a conflicted branch to a run. */
export interface ConflictRunContext {
  baseRefOid: string | null;
  baseBranch: string;
  /** The branch head before the run; a push has to move past it. */
  startHead: string | null;
  headRefOid: string | null;
}

/**
 * Starts the resolution in the ticket's own worktree and resolves when that run
 * has settled, with the trace it left. `null` means the board could not start
 * now (no free slot, no checkout) and the next pass may try again.
 */
export type ConflictResolver = (
  ticket: Ticket,
  context: ConflictRunContext,
) => Promise<RunStatus | null>;

/**
 * What the resolution run actually did, in the words of its own trace: the
 * files it opened and the commands it ran. This is a decision the board writes
 * for the person, so it never asks the agent to describe itself.
 */
export function conflictDigest(actions: AgentAction[]): string {
  const read: string[] = [];
  const edited: string[] = [];
  const commands: string[] = [];
  const seen = new Set<string>();
  const add = (target: string[], value: string): void => {
    const detail = value.trim();
    if (!detail) return;
    const key = `${target === commands ? "ran" : "touched"}:${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    target.push(detail);
  };

  for (const action of actions.slice(-12)) {
    const tool = action.tool ?? "";
    if (tool === "read" || tool === "grep" || tool === "find" || tool === "ls") {
      add(read, action.detail || action.label);
    } else if (tool === "edit" || tool === "write") {
      add(edited, action.detail || action.label);
    } else if (tool === "bash") {
      add(commands, action.detail || action.label);
    }
  }

  const parts: string[] = [];
  if (read.length > 0) parts.push(`read ${read.join(", ")}`);
  if (edited.length > 0) parts.push(`edited ${edited.join(", ")}`);
  if (commands.length > 0)
    parts.push(`ran ${commands.map((command) => `\`${command}\``).join(", ")}`);
  if (parts.length === 0) return "The conflict run left no tool calls in its trace.";
  return `What the conflict run did, from its own trace: it ${parts.join("; it ")}.`;
}

export interface MergeWatcherOptions {
  db: ZelioDb;
  /** The repo the worktrees belong to. */
  root: string;
  /**
   * The checkout root for one ticket, when cards may live in added repos. A
   * throw means the card has no reachable repo, and the pass skips it.
   */
  rootFor?: (ticket: Ticket) => string;
  ghCommand?: string;
  /** Poll period. Defaults to `MERGE_POLL_MS`. */
  intervalMs?: number;
  /**
   * Whether a run still owns the ticket's checkout. A merge must not delete a
   * directory the run manager is still reading a diff from, so the pass waits
   * for the next tick instead.
   */
  isBusy?: (ticketId: string) => boolean;
  /**
   * How the board repairs a pull request that no longer merges. Absent means
   * this watcher only observes, which is what tests and a board without a run
   * manager use.
   */
  resolveConflict?: ConflictResolver;
  onMergeabilityChange?: () => void;
  /**
   * Called when a card is merged or closed, and again after every pass, so cards
   * waiting on a merge are re-checked even after a restart. A closed card is
   * already deleted by then, so it is handed over to be named.
   */
  onSettled?: (closed?: Ticket) => void;
}

/**
 * Watches the `review` column against GitHub, so a card is only in it while a
 * diff is really waiting for a person. One pass reads each review ticket's own
 * checkout, so a ticket whose worktree is gone (or a person's unrelated PR in
 * the repo root) can never move the wrong card.
 */
export class MergeWatcher {
  private readonly db: ZelioDb;
  private readonly root: string;
  private readonly rootFor?: (ticket: Ticket) => string;
  private readonly ghCommand: string;
  private readonly intervalMs: number;
  private readonly isBusy: (ticketId: string) => boolean;
  private readonly resolveConflict?: ConflictResolver;
  private readonly onMergeabilityChange?: () => void;
  private readonly onSettled?: (closed?: Ticket) => void;
  private polling: Promise<void> | null = null;
  private timer?: NodeJS.Timeout;
  /**
   * The base commit each ticket's conflict was last handed to a run for. One
   * attempt per main commit is the rule: a resolution that failed must not be
   * retried against the same main, and a poll must not start a second run for a
   * conflict that is already being repaired.
   */
  private readonly attemptedBase = new Map<string, string>();
  /** Tickets with a resolution run in flight, before `isBusy` can see it. */
  private readonly resolving = new Set<string>();
  /**
   * Tickets seen closed on the previous pass. Deleting a card is destructive, so
   * one observation is not enough: GitHub can report `CLOSED` for a moment
   * around a merge, and the next pass sees `MERGED`. Only a close that survives
   * two passes is treated as the person saying the work is not landing.
   */
  private readonly closedOnce = new Map<string, string>();
  private readonly observations = new Map<string, "mergeable" | "conflicting" | "unknown">();

  getMergeability(ticketId: string): "mergeable" | "conflicting" | "unknown" {
    return this.observations.get(ticketId) ?? "unknown";
  }

  constructor({
    db,
    root,
    rootFor,
    ghCommand = "gh",
    intervalMs = MERGE_POLL_MS,
    isBusy = () => false,
    resolveConflict,
    onMergeabilityChange,
    onSettled,
  }: MergeWatcherOptions) {
    this.db = db;
    this.root = root;
    this.rootFor = rootFor;
    this.ghCommand = ghCommand;
    this.intervalMs = intervalMs;
    this.isBusy = isBusy;
    this.resolveConflict = resolveConflict;
    this.onMergeabilityChange = onMergeabilityChange;
    this.onSettled = onSettled;
  }

  /** The checkout root a ticket lives in, or null when its repo is unreachable. */
  private rootOf(ticket: Ticket): string | null {
    if (!this.rootFor) return this.root;
    try {
      return this.rootFor(ticket);
    } catch {
      return null;
    }
  }

  /** Starts the background poll. Unref'd, so a board does not pin the process. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      // A background observation must never surface as an unhandled rejection:
      // the person did not ask for this pass and cannot act on it.
      void this.poll().catch(() => {});
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One pass. Overlapping calls share the pass already in flight. */
  poll(): Promise<void> {
    if (this.polling) return this.polling;
    this.polling = this.scan().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async scan(): Promise<void> {
    for (const ticket of this.db.listTickets()) {
      if (ticket.state !== "review") continue;
      // A run is still finishing with this checkout in hand.
      if (this.isBusy(ticket.id)) continue;
      // oxlint-disable-next-line no-await-in-loop
      await this.observe(ticket);
    }
    this.onSettled?.();
  }

  private async observe(ticket: Ticket): Promise<void> {
    const setObservation = (value: "mergeable" | "conflicting" | "unknown") => {
      if (this.observations.get(ticket.id) === value) return;
      this.observations.set(ticket.id, value);
      this.onMergeabilityChange?.();
    };
    let path: string;
    try {
      const repoRoot = this.rootOf(ticket);
      if (!repoRoot) return;
      path = worktreePath(repoRoot, ticket.id);
    } catch {
      return; // An id that cannot name a checkout cannot have one either.
    }
    // Only observe tickets with an existing checkout; never create one to poll.
    if (!existsSync(join(path, ".git"))) {
      setObservation("unknown");
      return;
    }

    const prUrl = ticket.pr_url;
    if (!prUrl) {
      this.closedOnce.delete(ticket.id);
      setObservation("unknown");
      return;
    }
    const pr = await readPullRequest(path, prUrl, this.ghCommand);
    // The card or its recorded PR may have changed while `gh` was answering.
    const current = this.db.getTicket(ticket.id);
    if (!current || current.state !== "review" || current.pr_url !== prUrl) {
      this.closedOnce.delete(ticket.id);
      return;
    }
    if (!pr) {
      this.closedOnce.delete(ticket.id);
      setObservation("unknown");
      return;
    }

    setObservation(
      pr.mergeable === "MERGEABLE" && pr.mergeStateStatus !== "DIRTY"
        ? "mergeable"
        : hasMergeConflict(pr)
          ? "conflicting"
          : "unknown",
    );

    // A close is destructive, so it needs two passes: a merged PR can report
    // `CLOSED` for one poll and `MERGED` on the next, and the card must not be
    // deleted for a state GitHub was still settling.
    if (pr.state === "CLOSED") {
      if (this.closedOnce.get(ticket.id) !== prUrl) {
        this.closedOnce.set(ticket.id, prUrl);
        return;
      }
      this.closedOnce.delete(ticket.id);
      await this.discard(current);
      return;
    }
    this.closedOnce.delete(ticket.id);
    if (pr.state === "MERGED") {
      await this.finish(current, pr);
      return;
    }
    if (pr.state !== "OPEN") return;

    // A pull request that still merges is the normal case: nothing to repair.
    if (!hasMergeConflict(pr)) return;
    this.repair(current, pr, path);
  }

  /** The merge already happened on GitHub; the card says so and the ticket retires. */
  private async finish(ticket: Ticket, pr: PullRequest): Promise<void> {
    let closed: Ticket;
    try {
      // `merged_at` is what cards waiting on this one read: done alone is not it.
      closed = this.db.transition(ticket.id, "done", { merged_at: new Date().toISOString() });
    } catch {
      // Another actor won the race, or the state machine refused. Either way
      // the ticket is not ours to move, and a background pass must not throw.
      return;
    }

    this.db.addComment({
      ticket_id: ticket.id,
      type: "system",
      author: "github",
      text: `Pull request merged: ${pr.url ?? "the ticket branch"}`,
    });

    // The merge is the review, so there is nothing left to check out or review.
    const repoRoot = this.rootOf(closed);
    if (repoRoot) await retireWorktree(repoRoot, ticket.id, closed.branch);
    this.onSettled?.(closed);
  }

  /**
   * Hand a conflicted branch to an agent, once per main commit. The pass does
   * not wait for the run: a repair takes minutes, and the rest of the review
   * column still has to be observed meanwhile. The run's ending is reconciled
   * by the promise below, not by a later poll.
   */
  private repair(ticket: Ticket, pr: PullRequest, path: string): void {
    const resolve = this.resolveConflict;
    if (!resolve) return;
    if (this.resolving.has(ticket.id) || this.isBusy(ticket.id)) return;

    const base = pr.baseRefOid ?? "";
    if (this.attemptedBase.get(ticket.id) === base) return;

    this.resolving.add(ticket.id);
    const startHead = worktreeHead(path);
    void this.resolveConflictRun(resolve, ticket, pr, path, startHead)
      .catch(() => {})
      .finally(() => {
        this.resolving.delete(ticket.id);
      });
  }

  private async resolveConflictRun(
    resolve: ConflictResolver,
    ticket: Ticket,
    pr: PullRequest,
    path: string,
    startHead: string | null,
  ): Promise<void> {
    const base = pr.baseRefOid ?? "";
    let settled: RunStatus | null;
    try {
      settled = await resolve(ticket, {
        baseRefOid: pr.baseRefOid,
        baseBranch: "main",
        startHead,
        headRefOid: pr.headRefOid,
      });
    } catch {
      // A run that could not start is not a failed resolution: leave the base
      // unclaimed so a later pass can try when the board has room.
      return;
    }
    // `null` is "not now" — the card keeps waiting for a free slot.
    if (!settled) return;

    // The attempt is spent whether it worked or not. A second run against the
    // same main commit would pay twice for the same conflict.
    this.attemptedBase.set(ticket.id, base);

    this.note(
      ticket.id,
      `Main moved and the pull request now has a merge conflict. Resolving it in the ticket's own worktree.`,
    );

    // The person may have moved the card while the run worked; a repair never
    // overrules them.
    const current = this.db.getTicket(ticket.id);
    if (!current || current.state !== "review") return;

    const facts = await readMergeCommit(path, startHead);
    const fixed = facts.moved && facts.merge && facts.pushed && facts.conflicts.length === 0;

    // The run's own trace is the record of what it did, whether or not the
    // merge landed.
    this.db.addComment({
      ticket_id: ticket.id,
      type: "decision",
      author: "zelio",
      text: conflictDigest(settled.actions ?? []),
    });

    if (fixed) {
      this.note(
        ticket.id,
        `Merge conflict resolved: main is now merged into the ticket branch at ${
          facts.head?.slice(0, 7) ?? "a new commit"
        } and the branch is pushed. The card stays in Review.`,
      );
      return;
    }

    const reason =
      facts.conflicts.length > 0
        ? `git still reports ${facts.conflicts.length} unmerged ${facts.conflicts.length === 1 ? "path" : "paths"}`
        : !facts.moved
          ? "the branch did not move"
          : !facts.merge
            ? "the branch has no merge commit"
            : "the merge was not pushed";
    this.note(
      ticket.id,
      `The merge conflict is still open: ${reason}. The card is back in Review, and the board will not try this main commit again.`,
    );
  }

  /** One board event, in the board's own voice. */
  private note(ticketId: string, text: string): void {
    this.db.addComment({ ticket_id: ticketId, type: "system", author: "zelio", text });
  }

  /**
   * Somebody closed the pull request, which is the person saying this work is
   * not landing. The card was waiting for a diff, so it stops waiting: the row
   * goes and the checkout and branch go with it.
   *
   * The branch is retired too. With the row gone nothing on the board would ever
   * point at it again, and a close is the person saying this work is not landing.
   * A checkout git refuses to remove is not worth failing a background pass over
   * — retiring is quiet by design.
   */
  private async discard(ticket: Ticket): Promise<void> {
    const removed = this.db.deleteTicket(ticket.id);
    if (!removed) return;
    // Before any await: whoever waited on this card should hear why it is gone.
    this.onSettled?.(removed);
    const repoRoot = this.rootOf(removed);
    if (repoRoot) await retireWorktree(repoRoot, ticket.id, removed.branch);
  }
}
