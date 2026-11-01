import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;

export interface WorktreeDiff {
  status: string;
  diff: string;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["-C", cwd, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

/** What the agent left behind, captured after the process is gone. */
export async function captureWorktree(path: string): Promise<WorktreeDiff> {
  const [status, diff] = await Promise.all([
    git(path, ["status", "--porcelain"]),
    // HEAD includes staged and unstaged changes. Untracked files still show in
    // `status`; a full render of them belongs to the review surface, not here.
    git(path, ["diff", "--no-color", "HEAD", "--"]),
  ]);
  return { status, diff };
}
