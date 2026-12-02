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
 * Removal happens when the ticket closes: a merge, a move to Done, or a row
 * deleted because its pull request was closed. Until then the checkout is the
 * review surface. Closing takes the directory, the registration, the local
 * branch and the branch on `origin`, so the ticket leaves no claim behind. A
 * cancelled ticket is not closed this way: it keeps both.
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
const FETCH_TIMEOUT_MS = 60_000;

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
 * How much of a title's slug a branch carries. A title is a sentence, not a
 * ref: past this length git's own limits and the person's terminal make the
 * name unreadable, and the ticket id is what actually identifies the branch.
 */
const SLUG_LIMIT = 40;

/**
 * Caps a slug at `SLUG_LIMIT`, dropping a half word rather than shipping one.
 * A single word longer than the limit has no word boundary to fall back on, so
 * it is hard-cut: the branch still has to exist for the agent to commit.
 */
function capSlug(slug: string): string {
  if (slug.length <= SLUG_LIMIT) return slug;
  const cut = slug.slice(0, SLUG_LIMIT).replace(/-+$/, "");
  const breakAt = cut.lastIndexOf("-");
  return breakAt > 0 ? cut.slice(0, breakAt).replace(/-+$/, "") : cut;
}

/**
 * The branch name a title implies. Unknown leading words and titles that have
 * no slug at all still get a branch: the ticket id is always usable, and an
 * agent with nowhere to commit cannot finish the ticket.
 */
export function branchName(title: string, ticketId: string): string {
  const id = safeId(ticketId);
  const slug = capSlug(
    title
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, ""),
  );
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
 * Brings the remote-tracking branches up to date, for a ticket that builds on a
 * pull request merged on GitHub. The local branches are not touched. A repo with
 * no `origin` has nothing to ask and answers true; false means the remote could
 * not be read.
 */
export async function fetchOrigin(root: string): Promise<boolean> {
  try {
    await git(root, ["remote", "get-url", "origin"]);
  } catch {
    return true;
  }
  try {
    await exec("git", ["-C", root, "fetch", "--quiet", "origin"], {
      timeout: FETCH_TIMEOUT_MS,
      // A background fetch has nobody to type a password.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The ticket branch starts from main, not from whatever branch the person
 * happens to have checked out. Starting from HEAD while an unmerged feature
 * branch is open makes the ticket PR inherit that branch's commits.
 *
 * `needsRemote` is a ticket that waited for merges: those land on `origin/main`,
 * so it wins whenever it holds commits the local main does not.
 */
async function resolveBase(root: string, ticketId: string, needsRemote: boolean): Promise<string> {
  if (needsRemote) {
    const behind = await git(root, [
      "rev-list",
      "--count",
      "refs/heads/main..refs/remotes/origin/main",
    ]).then(
      (count) => Number(count.trim()) > 0,
      () => false,
    );
    if (behind) return "refs/remotes/origin/main";
  }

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
  needsRemote = false,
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
  const base = await resolveBase(root, id, needsRemote);
  // Callers that only know the id (older tests, a caller rebuilding a
  // checkout) keep the id-derived name; a real start always passes the title.
  const wanted = recordedBranch?.trim() || (title ? branchName(title, id) : worktreeBranch(id));
  const branch = await availableBranch(root, wanted, id);
  mkdirSync(dirname(path), { recursive: true });

  // The branch outlives the directory: a worktree removed by hand still leaves
  // the branch behind, and the next start must continue it, not fail on it.
  const hasBranch = await branchExists(root, branch);

  // `--no-track`: a branch cut from origin/main must not take it as its upstream,
  // or a bare `git push` could aim at main.
  await git(root, [
    "worktree",
    "add",
    path,
    ...(hasBranch ? [branch] : ["--no-track", "-b", branch, base]),
  ]);

  return { path, branch, created: true };
}

/**
 * Drops the ticket's checkout and registration, leaving its branch alone. This
 * is the half of retirement that `retireWorktree` builds on; a checkout that is
 * already gone, or one git refuses to remove, is not worth failing a background
 * pass over.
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

/** The branch a checkout is on, or null when there is no checkout to read. */
async function checkoutBranch(path: string): Promise<string | null> {
  if (!existsSync(join(path, ".git"))) return null;
  try {
    return (await git(path, ["branch", "--show-current"])).trim() || null;
  } catch {
    return null;
  }
}

/** The repository's default branch, from origin HEAD or the root checkout. */
async function defaultBranch(root: string): Promise<string | null> {
  try {
    const ref = (await git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).trim();
    const name = ref.replace(/^origin\//, "");
    if (name) return name;
  } catch {
    // No origin HEAD; the root checkout is the next best evidence.
  }
  try {
    return (await git(root, ["branch", "--show-current"])).trim() || null;
  } catch {
    return null;
  }
}

/** A ref the person's repository can be asked to delete without options. */
function usableBranch(branch: string): boolean {
  return /^[A-Za-z0-9._/-]+$/.test(branch) && !branch.startsWith("-");
}

/** Branch names this board must never delete, whatever a ticket records. */
const PROTECTED_BRANCHES = new Set(["HEAD", "main", "master"]);

function deletableBranch(branch: string, defaultName: string | null): boolean {
  return usableBranch(branch) && !PROTECTED_BRANCHES.has(branch) && branch !== defaultName;
}

/** A branch this ticket can own without a recorded branch. */
function belongsToTicket(branch: string, id: string): boolean {
  return branch === worktreeBranch(id) || branch.endsWith(`-${id}`);
}

/**
 * Deletes the branch locally, ignoring a ref that is already gone. `-D` is
 * deliberate: a closing ticket's work is often unmerged, and a branch that is
 * kept because git calls it unmerged is the leftover this function exists to
 * remove.
 */
async function deleteLocalBranch(root: string, branch: string): Promise<void> {
  if (!usableBranch(branch)) return;
  await git(root, ["branch", "-D", "--", branch]).catch(() => "");
}

/**
 * Deletes the branch on `origin`. A board with no origin, or one reached from a
 * machine that is offline, is still a board: the local close already happened,
 * so a remote that cannot answer is not an error the person has to clear.
 */
async function deleteRemoteBranch(root: string, branch: string): Promise<void> {
  if (!usableBranch(branch)) return;
  await exec("git", ["-C", root, "push", "--quiet", "origin", "--delete", branch], {
    timeout: GIT_TIMEOUT_MS,
  }).catch(() => undefined);
}

/**
 * Retires everything a closing ticket owns: its checkout, its local branch and
 * its branch on origin. This is the Done ending and the deleted-row ending —
 * a merged pull request, a Review card dragged to Done, a person's delete, and
 * the watcher dropping a row whose PR was closed.
 *
 * It is deliberately quiet. The card has already closed, so a worktree git will
 * not remove, a missing origin or an unreachable one must not turn the close
 * into an error for the person to clear. The local removal is synchronous; the
 * origin delete is best-effort off the close path, so a hanging remote cannot
 * hold the card on Done or block a delete.
 */
export async function retireWorktree(
  root: string,
  ticketId: string,
  recordedBranch?: string | null,
): Promise<boolean> {
  let id: string;
  try {
    id = safeId(ticketId);
  } catch {
    return false;
  }

  const path = worktreePath(root, id);
  const defaultName = await defaultBranch(root);
  const recorded = recordedBranch?.trim();
  let branch: string | null = null;
  if (recorded) {
    // The recorded branch is the ticket's identity. The checkout may have been
    // moved by the agent, so its current branch is not evidence about ownership.
    if (deletableBranch(recorded, defaultName)) branch = recorded;
  } else {
    // Before the branch column existed, the ticket branch was id-derived. A
    // checkout on anything else is not proof this ticket owns that branch.
    const checkedOut = await checkoutBranch(path);
    if (checkedOut && belongsToTicket(checkedOut, id) && deletableBranch(checkedOut, defaultName)) {
      branch = checkedOut;
    }
  }

  const removed = await removeWorktree(root, id).catch(() => false);
  if (branch) {
    await deleteLocalBranch(root, branch);
    // The local claim is gone. Origin is best-effort and must not hold the
    // card on Done, so the push is deliberately off the close path.
    void deleteRemoteBranch(root, branch);
  }
  return removed;
}
