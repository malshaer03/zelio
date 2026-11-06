import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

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

  // A run that made no commits has nothing to report and cannot have opened a
  // PR on a fresh branch; skip the extra git and network calls.
  if (commits.length === 0) return { branch: null, commits, prUrl: null };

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
 * known starting point rather than half-written files.
 */
export async function commitAttempt(path: string, message: string): Promise<boolean> {
  try {
    await git(path, ["add", "-A"]);
    await git(path, [
      "-c",
      "user.name=zelio",
      "-c",
      "user.email=zelio@localhost",
      "commit",
      "-m",
      message,
    ]);
    return true;
  } catch {
    // Nothing staged, or git refused: the tree is already where it was.
    return false;
  }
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

/** What the agent left behind, captured after the process is gone. */
export async function captureWorktree(
  path: string,
  since: string | null = null,
): Promise<WorktreeDiff> {
  const [status, diff] = await Promise.all([
    git(path, ["status", "--porcelain"]),
    // From the starting commit to the working tree: committed work and any
    // uncommitted edits belong in the same review. Untracked files still show
    // in `status`; rendering them belongs to the review surface, not here.
    git(path, ["diff", "--no-color", since ?? "HEAD", "--"]),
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
