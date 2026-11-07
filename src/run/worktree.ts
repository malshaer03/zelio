import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

/**
 * A ticket runs in its own checkout, not in the repo the person is reading.
 *
 * The worktree lives under `.zelio/worktrees/T-12` on branch `zelio/T-12`, both
 * derived from the ticket id, so no column has to remember a path and a
 * restarted board finds the same one. `git worktree` shares the object database
 * with the main checkout: a second ticket costs a directory, not a clone.
 *
 * Creation happens once and is idempotent: a re-start after `blocked` or
 * `review`, and a start after a cancel, all reuse what is already there.
 *
 * Removal happens when the ticket leaves the board — moved to `done` or deleted.
 * Until then the checkout is the review surface. Retirement takes the directory
 * and the registration, and the branch on `origin`, but never the local branch:
 * `zelio/T-12` is the record of what the ticket did, and it outlives both.
 */

export type WorktreeFailure = "not-a-repo" | "no-commits" | "path-conflict" | "git";

export class WorktreeError extends Error {
  constructor(
    readonly kind: WorktreeFailure,
    message: string,
  ) {
    super(message);
    this.name = "WorktreeError";
  }
}

export interface Worktree {
  path: string;
  branch: string;
  /** False when the ticket had already been given one, e.g. after a cancel. */
  created: boolean;
}

const exec = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;

/** Ticket ids are ours (`T-` plus hex), but they end up in a path and a ref. */
function safeId(ticketId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(ticketId) || ticketId.startsWith(".")) {
    throw new WorktreeError("path-conflict", `not a usable ticket id: ${ticketId}`);
  }
  return ticketId;
}

export function worktreePath(root: string, ticketId: string): string {
  return join(resolve(root), ".zelio", "worktrees", safeId(ticketId));
}

export function worktreeBranch(ticketId: string): string {
  return `zelio/${safeId(ticketId)}`;
}

async function git(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("git", ["-C", root, ...args], { timeout: GIT_TIMEOUT_MS });
    return stdout;
  } catch (cause) {
    const reason =
      cause && typeof cause === "object" && "stderr" in cause
        ? String(cause.stderr).trim().split("\n")[0]
        : cause instanceof Error
          ? cause.message
          : "git failed";
    throw new WorktreeError("git", reason || "git failed");
  }
}

/**
 * Checks what a worktree cannot say for itself. The refusal is checked before
 * any side effect: an agent with no commit to branch from would "run" and write
 * its work somewhere nobody can review.
 */
async function assertCanBranch(root: string, ticketId: string): Promise<void> {
  try {
    await exec("git", ["-C", root, "rev-parse", "--git-dir"], { timeout: GIT_TIMEOUT_MS });
  } catch {
    throw new WorktreeError(
      "not-a-repo",
      `cannot start ${ticketId}: ${root} is not a git repository`,
    );
  }
}

/**
 * The ticket branch starts from main, not from whatever branch the person
 * happens to have checked out. Starting from HEAD while an unmerged feature
 * branch is open makes the ticket PR inherit that branch's commits.
 */
async function resolveBase(root: string, ticketId: string): Promise<string> {
  for (const ref of ["refs/heads/main", "refs/remotes/origin/main"]) {
    try {
      // Candidate order matters: the local main is the branch the person
      // expects, and a stale origin/main should not silently become the base.
      // oxlint-disable-next-line no-await-in-loop
      await git(root, ["rev-parse", "--verify", "--quiet", ref]);
      return ref;
    } catch {
      // Try the next name; a repo without main still gets the HEAD fallback.
    }
  }

  try {
    await git(root, ["rev-parse", "--verify", "HEAD"]);
    return "HEAD";
  } catch {
    throw new WorktreeError(
      "no-commits",
      `cannot start ${ticketId}: the repo has no commits to branch from`,
    );
  }
}

export async function ensureWorktree(root: string, ticketId: string): Promise<Worktree> {
  const id = safeId(ticketId);
  const branch = worktreeBranch(id);
  const path = worktreePath(root, id);

  // A linked worktree's `.git` is a file, not a directory: this is the cheap
  // check, and it keeps the common re-start away from git entirely.
  if (existsSync(join(path, ".git"))) return { path, branch, created: false };

  if (existsSync(path)) {
    throw new WorktreeError(
      "path-conflict",
      `cannot start ${id}: ${path} exists but is not a git worktree`,
    );
  }

  await assertCanBranch(root, id);
  const base = await resolveBase(root, id);
  mkdirSync(dirname(path), { recursive: true });

  // The branch outlives the directory: a worktree removed by hand still leaves
  // `zelio/T-12` behind, and the next start must continue it, not fail on it.
  const hasBranch = await git(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`,
  ]).then(
    () => true,
    () => false,
  );

  await git(root, ["worktree", "add", path, ...(hasBranch ? [branch] : ["-b", branch, base])]);

  return { path, branch, created: true };
}

/**
 * Drops the ticket's checkout. The branch survives on purpose: `git log
 * zelio/T-12` still answers what the ticket did. A checkout that is already
 * gone, or one git refuses to remove, is not worth failing a background pass
 * over.
 */
export async function removeWorktree(root: string, ticketId: string): Promise<boolean> {
  const id = safeId(ticketId);
  const path = worktreePath(root, id);
  if (!existsSync(join(path, ".git"))) {
    // The directory went away by hand; `prune` clears the stale registration
    // so `git worktree list` stops mentioning a checkout that is not there.
    await git(root, ["worktree", "prune"]).catch(() => "");
    return false;
  }

  try {
    await git(root, ["worktree", "remove", "--force", path]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The ticket's branch on `origin`, if the repository has that remote at all.
 * A branch that was never pushed, a repo with no `origin`, and a remote that
 * refuses the delete are all the same answer: nothing to clean up here. This
 * runs after the card has already moved, so a missing remote must never turn
 * into an error the person has to read.
 */
async function deleteRemoteBranch(root: string, ticketId: string): Promise<boolean> {
  const branch = worktreeBranch(ticketId);
  try {
    const remotes = await git(root, ["remote"]);
    if (!remotes.split(/\s+/).includes("origin")) return false;
    await git(root, ["push", "origin", "--delete", branch]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Retires a ticket's checkout and its branch on origin. `done` and `delete` are
 * the two ways a ticket leaves the board, and neither may leave a checkout
 * under `.zelio/worktrees` or a `zelio/<id>` ref on the remote.
 *
 * The local branch stays on purpose: it is the record of what the ticket did,
 * and nothing about reading it needs a remote. Every step is best-effort,
 * because a repo with no `origin` and a checkout removed by hand are normal
 * states, not failures — the card has already moved either way.
 */
export async function retireWorktree(
  root: string,
  ticketId: string,
): Promise<{ removed: boolean; branchDeleted: boolean }> {
  const removed = await removeWorktree(root, ticketId).catch(() => false);
  const branchDeleted = await deleteRemoteBranch(root, ticketId).catch(() => false);
  return { removed, branchDeleted };
}
