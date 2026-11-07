import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

/**
 * A ticket runs in its own checkout, not in the repo the person is reading.
 *
 * The worktree lives under `.zelio/worktrees/T-12`, derived from the ticket id,
 * so no column has to remember a path and a restarted board finds the same one.
 * The branch says what the work is, `feat/<title-slug>`, in the conventional
 * shape a person reads in `git branch`: `feat/add-a-quick-button-to-the-board`.
 * `git worktree` shares the object database with the main checkout: a second
 * ticket costs a directory, not a clone.
 *
 * Creation happens once and is idempotent: a re-start after `blocked` or
 * `review`, and a start after a cancel, all reuse what is already there — on
 * the branch it already has, even if the title was edited since. Ownership is
 * recorded in git's own branch config, so a removed checkout still finds the
 * branch it left behind. A ticket that already had a `zelio/T-12` branch from
 * an older board keeps it, so the work that landed there is not orphaned.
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

/** What the card says the branch is named after. */
export interface WorktreeOptions {
  /** The title, read once to name the branch. An edit later must not move it. */
  title?: string | null;
  /** The branch the board already recorded for this ticket, if it has one. */
  branch?: string | null;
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
 * A title as a ref fragment: "Add a Quick button to the board" becomes
 * "add-a-quick-button-to-the-board". Anything that is not a letter or a digit
 * separates words, so punctuation does not become a hyphen soup; a title in
 * another script falls back to the ticket id rather than an empty name.
 */
export function branchSlug(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

/**
 * The branch a ticket's title asks for. The title is the name because a person
 * reads it in `git branch` and in the drawer; the ticket id only steps in when
 * the title has nothing git can use.
 */
export function worktreeBranch(ticketId: string, title?: string | null): string {
  const slug = branchSlug(title ?? "");
  return slug ? `feat/${slug}` : `feat/${safeId(ticketId).toLowerCase()}`;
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

async function branchExists(root: string, branch: string): Promise<boolean> {
  return git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
}

/**
 * Ownership is a git fact, not a board fact: the database can be lost, the
 * repo cannot. A branch's config says which ticket it belongs to, which is how
 * a restart after `git worktree remove` finds yesterday's branch without
 * trusting today's title.
 */
const OWNER_KEY = "zelio-ticket";

async function markOwner(root: string, branch: string, ticketId: string): Promise<void> {
  // Best effort on purpose: a config git refuses to write must not cost the
  // checkout that was just created.
  await git(root, ["config", `branch.${branch}.${OWNER_KEY}`, ticketId]).catch(() => "");
}

/** The branch whose git config says this ticket owns it, if it still exists. */
async function ownedBranch(root: string, ticketId: string): Promise<string | null> {
  const listed = await git(root, ["config", "--get-regexp", `^branch\\..*\\.${OWNER_KEY}$`]).catch(
    () => "",
  );
  const pattern = new RegExp(`^branch\\.(.+)\\.${OWNER_KEY} (.+)$`);
  for (const line of listed.split("\n")) {
    const [, branch, owner] = pattern.exec(line.trim()) ?? [];
    if (!branch || owner?.trim() !== ticketId) continue;
    // oxlint-disable-next-line no-await-in-loop
    if (await branchExists(root, branch)) return branch;
  }
  return null;
}

/**
 * The branch this ticket already owns, if it has one. A recorded branch wins,
 * then the `zelio/T-12` name an older board gave it, then the branch git says
 * this ticket owns. Only a ticket with none of those gets a name from its title
 * — and if another ticket already claimed that exact name, the next free one.
 */
async function pickBranch(
  root: string,
  ticketId: string,
  options: WorktreeOptions,
): Promise<{ branch: string; existing: boolean }> {
  const recorded = options.branch?.trim();
  if (recorded) {
    return { branch: recorded, existing: await branchExists(root, recorded) };
  }

  const legacy = `zelio/${ticketId}`;
  if (await branchExists(root, legacy)) return { branch: legacy, existing: true };

  const owned = await ownedBranch(root, ticketId);
  if (owned) return { branch: owned, existing: true };

  const base = worktreeBranch(ticketId, options.title);
  for (let attempt = 1; attempt < 100; attempt += 1) {
    const candidate = attempt === 1 ? base : `${base}-${attempt}`;
    // oxlint-disable-next-line no-await-in-loop
    if (!(await branchExists(root, candidate))) return { branch: candidate, existing: false };
  }
  throw new WorktreeError(
    "git",
    `cannot name a branch for ${ticketId}: every name starting at ${base} is taken`,
  );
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
  // reported is the one git says the checkout is on, not a name derived from
  // today's title: an edit between two starts must not move the work.
  if (existsSync(join(path, ".git"))) {
    const branch =
      (await currentBranch(path)) ?? options.branch ?? worktreeBranch(id, options.title);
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
  const picked = await pickBranch(root, id, options);
  mkdirSync(dirname(path), { recursive: true });

  // The branch outlives the directory, so re-attach when it is already there
  // rather than creating a second name from main for the same ticket.
  await git(root, [
    "worktree",
    "add",
    path,
    ...(picked.existing ? [picked.branch] : ["-b", picked.branch, base]),
  ]);
  if (!picked.existing) await markOwner(root, picked.branch, id);

  return { path, branch: picked.branch, created: true };
}

/**
 * The branch an existing checkout is on, without creating one. A board that
 * predates named branches can show what an old `zelio/T-12` checkout is on.
 */
export async function checkoutBranch(root: string, ticketId: string): Promise<string | null> {
  const path = worktreePath(root, safeId(ticketId));
  if (!existsSync(join(path, ".git"))) return null;
  return currentBranch(path);
}

/**
 * Drops the ticket's checkout once its pull request is merged. The branch
 * survives on purpose: `git log <the ticket branch>` still answers what the
 * ticket did. A checkout that is already gone, or one git refuses to remove,
 * is not worth failing a background pass over.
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
