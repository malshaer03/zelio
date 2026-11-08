import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

/**
 * A ticket runs in its own checkout, not in the repo the person is reading.
 *
 * The worktree lives under `.zelio/worktrees/T-12` on a branch named for the
 * ticket title in conventional form (`feat/add-title-search`). The path stays a
 * function of the id so no column has to remember it; the branch is recorded on
 * the ticket when the checkout is made. `git worktree` shares the object
 * database with the main checkout: a second ticket costs a directory, not a
 * clone.
 *
 * Creation happens once and is idempotent: a re-start after `blocked` or
 * `review`, and a start after a cancel, all reuse what is already there. An
 * existing checkout is read back rather than renamed, so a checkout made before
 * title branches (on `zelio/T-12`) keeps the name it already has.
 *
 * Removal happens when the ticket leaves the board — moved to `done` or deleted.
 * Until then the checkout is the review surface. Retirement takes the directory
 * and the registration, and the branch on `origin`, but never the local branch:
 * the branch is the record of what the ticket did, and it outlives both.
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

/** The branch a checkout made before title branches would be on. */
export function worktreeBranch(ticketId: string): string {
  return `zelio/${safeId(ticketId)}`;
}

/** The first word of a title, mapped to the conventional type it implies. */
const TYPES: Record<string, string> = {
  add: "feat",
  allow: "feat",
  create: "feat",
  enable: "feat",
  implement: "feat",
  introduce: "feat",
  support: "feat",
  build: "build",
  correct: "fix",
  fix: "fix",
  prevent: "fix",
  repair: "fix",
  resolve: "fix",
  ci: "ci",
  document: "docs",
  docs: "docs",
  chore: "chore",
  bump: "chore",
  depend: "chore",
  dependencies: "chore",
  update: "chore",
  upgrade: "chore",
  extract: "refactor",
  move: "refactor",
  refactor: "refactor",
  remove: "refactor",
  rename: "refactor",
  replace: "refactor",
  simplify: "refactor",
  split: "refactor",
  optimise: "perf",
  optimize: "perf",
  perf: "perf",
  speed: "perf",
  format: "style",
  style: "style",
  cover: "test",
  test: "test",
  tests: "test",
  revert: "revert",
};

/**
 * The branch name a title implies. Unknown leading words and titles that have
 * no slug at all still get a branch: the ticket id is always usable, and an
 * agent with nowhere to commit cannot finish the ticket.
 */
export function branchName(title: string, ticketId: string): string {
  const id = safeId(ticketId);
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const type = TYPES[slug.split("-")[0] ?? ""] ?? "chore";
  return `${type}/${slug || id}`;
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

/** Branch names currently checked out in any worktree, the main one included. */
async function branchesInUse(root: string): Promise<Set<string>> {
  const listing = await git(root, ["worktree", "list", "--porcelain"]);
  const branches = new Set<string>();
  for (const line of listing.split("\n")) {
    if (line.startsWith("branch refs/heads/")) {
      branches.add(line.slice("branch refs/heads/".length));
    }
  }
  return branches;
}

async function branchExists(root: string, branch: string): Promise<boolean> {
  return git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
}

/**
 * Two tickets can share a title, and a branch can only be checked out once. The
 * title's branch belongs to the first ticket; the second gets the same slug with
 * its own id appended. A branch with no checkout is reused: it is this ticket's
 * branch after a checkout was removed by hand.
 */
async function availableBranch(root: string, wanted: string, ticketId: string): Promise<string> {
  const inUse = await branchesInUse(root);
  if (!inUse.has(wanted)) return wanted;

  const suffixed = `${wanted}-${ticketId}`;
  if (!inUse.has(suffixed)) return suffixed;

  for (let attempt = 2; ; attempt += 1) {
    const candidate = `${suffixed}-${attempt}`;
    if (!inUse.has(candidate)) return candidate;
  }
}

export async function ensureWorktree(
  root: string,
  ticketId: string,
  title = "",
  recordedBranch?: string | null,
): Promise<Worktree> {
  const id = safeId(ticketId);
  const path = worktreePath(root, id);

  // A linked worktree's `.git` is a file, not a directory: this is the cheap
  // check, and it keeps the common re-start away from git entirely. The branch
  // is read from the checkout itself, so a title edited after the start does
  // not disagree with what git actually has checked out.
  if (existsSync(join(path, ".git"))) {
    const branch = (await git(path, ["branch", "--show-current"])).trim() || worktreeBranch(id);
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
  // Callers that only know the id (older tests, a caller rebuilding a
  // checkout) keep the id-derived name; a real start always passes the title.
  const wanted = recordedBranch?.trim() || (title ? branchName(title, id) : worktreeBranch(id));
  const branch = await availableBranch(root, wanted, id);
  mkdirSync(dirname(path), { recursive: true });

  // The branch outlives the directory: a worktree removed by hand still leaves
  // the branch behind, and the next start must continue it, not fail on it.
  const hasBranch = await branchExists(root, branch);

  await git(root, ["worktree", "add", path, ...(hasBranch ? [branch] : ["-b", branch, base])]);

  return { path, branch, created: true };
}

/**
 * Drops the ticket's checkout. The local branch survives on purpose: `git log
 * <branch>` still answers what the ticket did. A checkout that is already gone,
 * or one git refuses to remove, is not worth failing a background pass over.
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
