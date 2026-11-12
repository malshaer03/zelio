import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

import { commitTicketWork } from "./finish.js";

const exec = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;

export interface WorktreeDiff {
  status: string;
  diff: string;
}

export interface RunCommit {
  sha: string;
  subject: string;
}

export interface RunFacts {
  branch: string | null;
  commits: RunCommit[];
  prUrl: string | null;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["-C", cwd, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

/**
 * The tree the worktree's files would make if all of them were committed now,
 * untracked ones included and ignored ones left out: two equal hashes mean the
 * files are byte for byte the same. Built in a throwaway index seeded from the
 * real one, so the real index is never touched and unchanged files are not
 * hashed again. Null when it cannot be read, which callers must never treat as
 * unchanged.
 */
export function worktreeTree(path: string): string | null {
  const index = join(tmpdir(), `zelio-index-${randomUUID()}`);
  const run = (args: string[]) =>
    execFileSync("git", ["-C", path, ...args], {
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      env: { ...process.env, GIT_INDEX_FILE: index },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  try {
    const real = execFileSync("git", ["-C", path, "rev-parse", "--git-path", "index"], {
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    try {
      copyFileSync(isAbsolute(real) ? real : join(path, real), index);
    } catch {
      // No index yet: the throwaway one starts empty and hashes every file.
    }
    run(["add", "-A"]);
    return run(["write-tree"]) || null;
  } catch {
    return null;
  } finally {
    rmSync(index, { force: true });
  }
}

/** The commit the worktree started from, before the agent touches it. */
export function worktreeHead(path: string): string | null {
  try {
    return execFileSync("git", ["-C", path, "rev-parse", "HEAD"], {
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      // A worktree that has since been removed is a `null`, not a console full
      // of git's complaint: the caller decides what a missing checkout means.
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * The commits and pull request a run produced. `gh` is best-effort: a missing
 * CLI or an unauthenticated machine is not a run failure, and the commits are
 * still worth recording.
 */
export async function captureRunFacts(
  path: string,
  since: string | null,
  ghCommand = "gh",
): Promise<RunFacts> {
  const range = since ? `${since}..HEAD` : "-20";
  const log = await git(path, ["log", "--format=%H%x09%s", range]).catch(() => "");
  const commits = log
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [sha = "", ...subject] = line.split("\t");
      return { sha, subject: subject.join("\t") };
    });

  const branch = await git(path, ["branch", "--show-current"])
    .then((value) => value.trim() || null)
    .catch(() => null);

  // A branch with no upstream has not been pushed, so there cannot be a PR
  // yet; skip the network lookup entirely in that case.
  const hasUpstream = await git(path, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{upstream}",
  ]).then(
    () => true,
    () => false,
  );

  let prUrl: string | null = null;
  if (hasUpstream) {
    try {
      const { stdout } = await exec(ghCommand, ["pr", "view", "--json", "url", "--jq", ".url"], {
        cwd: path,
        timeout: 10_000,
      });
      prUrl = String(stdout).trim() || null;
    } catch {
      // No PR, no gh, or no network: commits are still the record.
    }
  }

  return { branch, commits, prUrl };
}

/**
 * Before a retry, whatever the failed attempt left uncommitted is committed on
 * the ticket branch. A retry must never lose work, and the next attempt needs a
 * known starting point rather than half-written files. Secret-looking files
 * (env files, keys, the .zelio directory) are never staged.
 */
export async function commitAttempt(path: string, message: string): Promise<boolean> {
  return (await commitTicketWork(path, message)).committed;
}

/**
 * What a conflict-resolution run actually produced, read from git rather than
 * from anything the agent said. "Resolved" is a claim; a pushed merge commit is
 * evidence, and it is the only thing the board is willing to call a fix.
 */
export interface MergeCommitFacts {
  /** The current head, or null when the checkout cannot answer. */
  head: string | null;
  /** True when HEAD moved off the commit the board saw before the run. */
  moved: boolean;
  /** True when HEAD has more than one parent, i.e. it is a merge commit. */
  merge: boolean;
  /** True when the ticket branch's upstream is exactly HEAD. */
  pushed: boolean;
  /** Paths git still reports as unmerged. */
  conflicts: string[];
}

/**
 * The pushed merge commit the resolution had to leave behind. Each question is
 * a separate git call that fails quietly: a checkout git cannot read is a run
 * that resolved nothing, not an error the person needs to see.
 */
export async function readMergeCommit(
  path: string,
  since: string | null,
): Promise<MergeCommitFacts> {
  const head = await git(path, ["rev-parse", "HEAD"])
    .then((value) => value.trim() || null)
    .catch(() => null);

  if (!head) return { head: null, moved: false, merge: false, pushed: false, conflicts: [] };

  const [parents, upstream, conflicts] = await Promise.all([
    git(path, ["rev-list", "--parents", "-n", "1", "HEAD"]).catch(() => ""),
    git(path, ["rev-parse", "@{upstream}"]).catch(() => ""),
    git(path, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ""),
  ]);

  return {
    head,
    moved: since === null ? true : head !== since,
    merge: parents.trim().split(/\s+/).length > 2,
    pushed: upstream.trim() === head,
    conflicts: conflicts
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  };
}

/**
 * Where the ticket's branch left the default branch. A review reads the whole
 * branch, not the last run's slice of it, so the diff starts here. Local and
 * remote copies of the default branch can each be stale, and the one nearest
 * to HEAD is the real fork point.
 */
async function branchBase(path: string): Promise<string | null> {
  let best: { sha: string; ahead: number } | null = null;
  for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
    try {
      const sha = (await git(path, ["merge-base", "HEAD", ref])).trim();
      if (!sha) continue;
      const ahead = Number((await git(path, ["rev-list", "--count", `${sha}..HEAD`])).trim());
      if (Number.isFinite(ahead) && (best === null || ahead < best.ahead)) best = { sha, ahead };
    } catch {
      // The ref does not exist here, or shares no history with HEAD.
    }
  }
  return best?.sha ?? null;
}

/**
 * What the agent left behind, captured after the process is gone. `since` is
 * the commit this run started from; it is only the base when the branch's fork
 * point cannot be found, because a follow-up run's own start commit would hide
 * the earlier runs' work from the ticket's changes.
 */
export async function captureWorktree(
  path: string,
  since: string | null = null,
): Promise<WorktreeDiff> {
  const base = (await branchBase(path)) ?? since ?? "HEAD";
  const [status, diff] = await Promise.all([
    git(path, ["status", "--porcelain"]),
    // From the branch's fork point to the working tree: every run's commits and
    // any uncommitted edits belong in the same review. Untracked files still
    // show in `status`; rendering them belongs to the review surface, not here.
    git(path, ["diff", "--no-color", base, "--"]),
  ]);
  return { status, diff };
}

export interface DiffFile {
  /** Path relative to the repo root. */
  path: string;
  additions: number;
  deletions: number;
  /** The unified patch for this one file, including its `diff --git` header. */
  patch: string;
}

export interface DiffSummary {
  files: DiffFile[];
  additions: number;
  deletions: number;
}

function unquotePath(value: string): string {
  let path = value.split("\t")[0]?.trim() ?? "";
  if (path.startsWith('"') && path.endsWith('"')) {
    path = path.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  if (path.startsWith("a/") || path.startsWith("b/")) path = path.slice(2);
  return path;
}

function pathOf(chunk: string): string {
  const plus = chunk.match(/^\+\+\+ (.+)$/m)?.[1];
  const minus = chunk.match(/^--- (.+)$/m)?.[1];
  for (const candidate of [plus, minus]) {
    if (!candidate) continue;
    const path = unquotePath(candidate);
    if (path && path !== "/dev/null") return path;
  }
  const header = chunk.match(/^diff --git (.+) (.+)$/m);
  return header ? unquotePath(header[2] ?? "") : "unknown";
}

/**
 * The run record stores git's unified diff. The UI needs files and counts, not
 * another git call, so the split happens here: one patch per file, with the
 * `+`/`-` counts a human scans before opening it.
 */
export function parseUnifiedDiff(text: string | null | undefined): DiffSummary {
  const source = (text ?? "").replace(/\r\n/g, "\n");
  const chunks = source
    .split(/^diff --git /m)
    .slice(1)
    .map((chunk) => `diff --git ${chunk}`);

  const files: DiffFile[] = chunks.map((patch) => {
    let additions = 0;
    let deletions = 0;
    for (const line of patch.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
    }
    return { path: pathOf(patch), additions, deletions, patch: patch.trimEnd() };
  });

  return {
    files,
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
  };
}
