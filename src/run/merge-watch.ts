import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import type { Ticket, ZelioDb } from "../db/db.js";
import { removeWorktree, worktreePath } from "./worktree.js";

/**
 * The one step Zelio cannot take for you is the merge. Once it happens on
 * GitHub, though, the board can stop pretending the ticket is still waiting:
 * `review` is done, the checkout has nothing left to protect, and the card
 * should say so without a person clicking anything.
 *
 * So this is a read-only observer. It asks `gh` about the ticket's own branch,
 * and only the two facts it needs come back: the pull request's state and URL.
 * It never merges, never pushes, never touches the local base branch, and it
 * leaves `zelio/T-<id>` alone so the branch still explains what landed.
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
 */
export async function readPullRequest(path: string, ghCommand = "gh"): Promise<PullRequest | null> {
  try {
    const { stdout } = await exec(ghCommand, ["pr", "view", "--json", "state,url"], {
      cwd: path,
      timeout: GH_TIMEOUT_MS,
    });
    const parsed = JSON.parse(String(stdout)) as { state?: unknown; url?: unknown };
    const state = typeof parsed.state === "string" ? parsed.state.toUpperCase() : "";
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
 * Watches the `review` column for a merge on GitHub. One pass reads each
 * review ticket's own checkout, so a ticket whose worktree is gone (or a
 * person's unrelated PR in the repo root) can never move the wrong card.
 */
export class MergeWatcher {
  private readonly db: ZelioDb;
  private readonly root: string;
  private readonly ghCommand: string;
  private readonly intervalMs: number;
  private readonly isBusy: (ticketId: string) => boolean;
  private polling: Promise<void> | null = null;
  private timer?: NodeJS.Timeout;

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
    if (!pr || pr.state !== "MERGED") return;

    // `gh` took a moment; the person may have moved the card meanwhile.
    const current = this.db.getTicket(ticket.id);
    if (!current || current.state !== "review") return;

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
}
