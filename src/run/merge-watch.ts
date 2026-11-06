import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import type { Ticket, ZelioDb } from "../db/db.js";
import { removeWorktree, worktreePath } from "./worktree.js";

/**
 * A review card is waiting on something that happens outside Zelio: the pull
 * request on GitHub. So the board reads that one fact back, and reconciles the
 * card with it — `review` is only true while a diff is actually waiting.
 *
 * Two outcomes and nothing else:
 *
 * - **merged** — `done`, the checkout goes, the branch stays. The card stops
 *   pretending the ticket is still someone's job without a person clicking.
 * - **closed without merging** — the work is not landing, so the card is deleted
 *   rather than parked. There is no diff to review and no merge to approve, and
 *   leaving it would fill the review column with cards that can never leave it.
 *
 * This is a read-only observer. It asks `gh` about the ticket's own branch, and
 * only the two facts it needs come back: the pull request's state and URL. It
 * never merges, never pushes, never touches the local base branch, and it never
 * deletes `zelio/T-<id>`, so the branch still explains what the ticket did.
 */

const exec = promisify(execFile);
const GH_TIMEOUT_MS = 10_000;

/** How often a board in the background checks its review column. */
export const MERGE_POLL_MS = 5_000;

export type PullRequestState = "OPEN" | "CLOSED" | "MERGED";

export interface PullRequest {
  state: PullRequestState;
  url: string | null;
}

const STATES = new Set(["OPEN", "CLOSED", "MERGED"]);

/**
 * What `gh` thinks of the checkout's pull request. Everything that is not a
 * clean answer — no `gh`, no login, no network, no PR, output that does not
 * parse — becomes `null`: an observation that could not be made is not an
 * error the person needs to see.
 *
 * `mergedAt` outranks `state`. GitHub has been seen reporting `CLOSED` for a
 * moment around a merge; a PR with a merge timestamp is merged, whatever the
 * state says, and this watcher must never delete work that landed.
 */
export async function readPullRequest(path: string, ghCommand = "gh"): Promise<PullRequest | null> {
  try {
    const { stdout } = await exec(ghCommand, ["pr", "view", "--json", "state,url,mergedAt"], {
      cwd: path,
      timeout: GH_TIMEOUT_MS,
    });
    const parsed = JSON.parse(String(stdout)) as {
      state?: unknown;
      url?: unknown;
      mergedAt?: unknown;
    };
    const mergedAt =
      typeof parsed.mergedAt === "string" && parsed.mergedAt ? parsed.mergedAt : null;
    const reported = typeof parsed.state === "string" ? parsed.state.toUpperCase() : "";
    const state = mergedAt ? "MERGED" : reported;
    if (!STATES.has(state)) return null;
    return {
      state: state as PullRequestState,
      url: typeof parsed.url === "string" && parsed.url ? parsed.url : null,
    };
  } catch {
    return null;
  }
}

export interface MergeWatcherOptions {
  db: ZelioDb;
  /** The repo the worktrees belong to. */
  root: string;
  ghCommand?: string;
  /** Poll period. Defaults to `MERGE_POLL_MS`. */
  intervalMs?: number;
  /**
   * Whether a run still owns the ticket's checkout. A merge must not delete a
   * directory the run manager is still reading a diff from, so the pass waits
   * for the next tick instead.
   */
  isBusy?: (ticketId: string) => boolean;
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
  private readonly ghCommand: string;
  private readonly intervalMs: number;
  private readonly isBusy: (ticketId: string) => boolean;
  private polling: Promise<void> | null = null;
  private timer?: NodeJS.Timeout;
  /**
   * Tickets seen closed on the previous pass. Deleting a card is destructive, so
   * one observation is not enough: GitHub can report `CLOSED` for a moment
   * around a merge, and the next pass sees `MERGED`. Only a close that survives
   * two passes is treated as the person saying the work is not landing.
   */
  private readonly closedOnce = new Set<string>();

  constructor({
    db,
    root,
    ghCommand = "gh",
    intervalMs = MERGE_POLL_MS,
    isBusy = () => false,
  }: MergeWatcherOptions) {
    this.db = db;
    this.root = root;
    this.ghCommand = ghCommand;
    this.intervalMs = intervalMs;
    this.isBusy = isBusy;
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
  }

  private async observe(ticket: Ticket): Promise<void> {
    let path: string;
    try {
      path = worktreePath(this.root, ticket.id);
    } catch {
      return; // An id that cannot name a checkout cannot have one either.
    }
    // `gh` run from the repo root would answer about whatever branch the person
    // has checked out. Only the ticket's own checkout is the ticket's PR.
    if (!existsSync(join(path, ".git"))) return;

    const pr = await readPullRequest(path, this.ghCommand);
    if (!pr) return;

    // `gh` took a moment; the person may have sent the card back meanwhile, in
    // which case the PR is no longer this board's to reconcile.
    const current = this.db.getTicket(ticket.id);
    if (!current || current.state !== "review") return;

    // A close is destructive, so it needs two passes: a merged PR can report
    // `CLOSED` for one poll and `MERGED` on the next, and the card must not be
    // deleted for a state GitHub was still settling.
    if (pr.state === "CLOSED") {
      if (!this.closedOnce.has(ticket.id)) {
        this.closedOnce.add(ticket.id);
        return;
      }
      this.closedOnce.delete(ticket.id);
      await this.discard(current);
      return;
    }
    this.closedOnce.delete(ticket.id);
    if (pr.state !== "MERGED") return;

    try {
      this.db.transition(ticket.id, "done");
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

    // The merge is the review, so the checkout has served its purpose. The
    // branch stays: removing it would erase what actually landed.
    await removeWorktree(this.root, ticket.id).catch(() => false);
  }

  /**
   * Somebody closed the pull request, which is the person saying this work is
   * not landing. The card was waiting for a diff, so it stops waiting: the row
   * goes and the checkout goes with it.
   *
   * The branch stays, exactly as it does for a merge, and it matters more here:
   * the row is gone, so `git log zelio/T-<id>` is all that is left of what the
   * ticket did. A checkout git refuses to remove is not worth failing a
   * background pass over — the card has already stopped lying either way.
   */
  private async discard(ticket: Ticket): Promise<void> {
    const removed = this.db.deleteTicket(ticket.id);
    if (!removed) return;
    await removeWorktree(this.root, ticket.id).catch(() => false);
  }
}
