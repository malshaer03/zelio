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
