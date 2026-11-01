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
 * Checks what a worktree cannot say for itself. Both conditions are refusals
 * rather than warnings: an agent with no commit to branch from would "run" and
 * write its work somewhere nobody can review.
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

  try {
    await exec("git", ["-C", root, "rev-parse", "--verify", "HEAD"], { timeout: GIT_TIMEOUT_MS });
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

  await git(root, ["worktree", "add", path, ...(hasBranch ? [branch] : ["-b", branch, "HEAD"])]);

  return { path, branch, created: true };
}
