import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { branchSuffix, CHANGE_TYPES, ticketBranch } from "./change-type.js";

/**
 * A ticket runs in its own checkout, not in the repo the person is reading.
 *
 * The worktree lives under `.zelio/worktrees/T-12`, derived from the ticket id,
 * so no column has to remember a path and a restarted board finds the same one.
 * The branch says what the ticket is, `<type>/<slug>-<id>`: `feat/ticket-search-
 * palette-4f4f27ad`. The type is the card's kind, the slug is its title, and the
 * id is what keeps two identically titled tickets off each other's branch.
 * `git worktree` shares the object database with the main checkout: a second
 * ticket costs a directory, not a clone.
 *
 * Creation happens once and is idempotent: a re-start after `blocked` or
 * `review`, and a start after a cancel, all reuse what is already there —
 * including its branch, even if the title has been edited since. A ticket that
 * already had a `zelio/T-12` branch from an older board keeps it, so the work
 * that landed there is not orphaned.
 *
 * Removal happens when the ticket is merged, not when it is done being worked
 * on: until then the checkout is the review surface. Removing it takes the
 * directory and the registration, never the branch — the ticket branch is the
 * record of what landed.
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

/** What the card says the branch is: its kind and, in words, what it does. */
export interface WorktreeOptions {
  title?: string | null;
  type?: string | null;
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

/**
 * The branch the checkout will be on. The name is built in `change-type.ts` so
 * the drawer can print the same one without importing git.
 */
export function worktreeBranch(ticketId: string, options: WorktreeOptions = {}): string {
  return ticketBranch(safeId(ticketId), options);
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

/** The branch a checkout is actually on, or null when git will not say. */
async function currentBranch(path: string): Promise<string | null> {
  const branch = await git(path, ["branch", "--show-current"]).catch(() => "");
  return branch.trim() || null;
}

async function branchExists(root: string, ref: string): Promise<boolean> {
  return git(root, ["rev-parse", "--verify", "--quiet", ref]).then(
    () => true,
    () => false,
  );
}

/**
 * The branch this ticket already owns, if any. The derived name comes first;
 * after that, a branch whose suffix is this ticket's id, which is how a title
 * edited between two starts still finds yesterday's work instead of opening a
 * second branch from main. `zelio/T-12` is the name an older board gave it.
 */
async function existingBranch(
  root: string,
  ticketId: string,
  derived: string,
): Promise<string | null> {
  for (const candidate of [derived, `zelio/${ticketId}`]) {
    // oxlint-disable-next-line no-await-in-loop
    if (await branchExists(root, `refs/heads/${candidate}`)) return candidate;
  }

  const suffix = `-${branchSuffix(ticketId)}`;
  const refs = await git(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).catch(
    () => "",
  );
  const found = refs
    .split("\n")
    .map((ref) => ref.trim())
    .find((ref) => ref.endsWith(suffix) && CHANGE_TYPES.some((type) => ref.startsWith(`${type}/`)));
  return found ?? null;
}

export async function ensureWorktree(
  root: string,
  ticketId: string,
  options: WorktreeOptions = {},
): Promise<Worktree> {
  const id = safeId(ticketId);
  const path = worktreePath(root, id);

  // A linked worktree's `.git` is a file, not a directory: this is the cheap
  // check, and it keeps the common re-start away from git entirely. The branch
  // it reports is the one git says it is on, not a name derived from today's
  // title: an edit between two starts must not move the checkout.
  if (existsSync(join(path, ".git"))) {
    const branch = (await currentBranch(path)) ?? worktreeBranch(id, options);
    return { path, branch, created: false };
  }

  if (existsSync(path)) {
    throw new WorktreeError(
      "path-conflict",
      `cannot start ${id}: ${path} exists but is not a git worktree`,
    );
  }

  await assertCanBranch(root, id);
  const base = await resolveBase(root, id);
  const derived = worktreeBranch(id, options);
  const existing = await existingBranch(root, id, derived);
  mkdirSync(dirname(path), { recursive: true });

  // The branch outlives the directory: a worktree removed by hand still leaves
  // the ticket's branch behind, and the next start continues it rather than
  // failing on it or opening a second one from main.
  if (existing) {
    await git(root, ["worktree", "add", path, existing]);
    return { path, branch: existing, created: true };
  }

  await git(root, ["worktree", "add", path, "-b", derived, base]);
  return { path, branch: derived, created: true };
}

/**
 * Drops the ticket's checkout once its pull request is merged. The branch
 * survives on purpose: `git log feat/what-it-did-4f4f27ad` still answers what
 * the ticket did.
 * A checkout that is already gone, or one git refuses to remove, is not worth
 * failing a background pass over.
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
