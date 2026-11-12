/**
 * The red check. A verify command that also passes on the code before the
 * ticket's change proves nothing about that change, so the board runs the
 * ticket's checks on the base commit with only the developer's test files
 * copied in. If every check still passes there, the tests do not detect the
 * change, and the work goes back to the developer.
 */
import { execFile } from "node:child_process";
import { access, copyFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { baseRef, runChecks, type VerifyCheck } from "./finish.js";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;

export type RedCheckResult =
  | { kind: "distinguishes" }
  | { kind: "proves-nothing"; testFiles: string[] }
  | { kind: "unavailable"; reason: string };

/** Whether a path is a test file by its location or its name, in any language the board runs. */
export function isTestPath(path: string): boolean {
  const segments = path.split("/");
  if (
    segments.some((segment) => segment === "test" || segment === "tests" || segment === "__tests__")
  ) {
    return true;
  }
  const name = segments[segments.length - 1] ?? "";
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(name) ||
    /^test_.*\.py$/.test(name) ||
    /_test\.(py|go)$/.test(name)
  );
}

/**
 * Every path the ticket changed against the base it branched from: committed,
 * uncommitted and untracked, deleted files included. Null when there is no base
 * to compare with.
 */
export async function ticketChanges(
  worktreePath: string,
): Promise<{ mergeBase: string; files: string[] } | null> {
  const base = await baseRef(worktreePath);
  if (!base) return null;
  const mergeBase = (await git(worktreePath, ["merge-base", "HEAD", base])).trim();
  const changed = (await git(worktreePath, ["diff", "--name-only", "-z", mergeBase])).split("\0");
  const untracked = (
    await git(worktreePath, ["ls-files", "--others", "--exclude-standard", "-z"])
  ).split("\0");
  return {
    mergeBase,
    files: [...new Set([...changed, ...untracked])].filter((path) => path !== ""),
  };
}

/**
 * Runs `checks` on the merge-base with the worktree's test changes copied in,
 * in a temporary detached worktree that is always removed. Never throws: any
 * failure to run is `unavailable`, which must never block the ticket.
 */
export async function redCheck(
  worktreePath: string,
  checks: VerifyCheck[],
  options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {},
): Promise<RedCheckResult> {
  if (checks.length === 0) return { kind: "distinguishes" };
  let tmp: string | null = null;
  let tree: string | null = null;
  try {
    const changes = await ticketChanges(worktreePath);
    if (!changes) return { kind: "unavailable", reason: "no base branch to compare against" };
    const { mergeBase } = changes;
    const candidates = changes.files.filter(isTestPath);
    const present = await Promise.all(candidates.map((path) => exists(join(worktreePath, path))));
    const testFiles = candidates.filter((_, index) => present[index]);

    tmp = await mkdtemp(join(tmpdir(), "zelio-red-"));
    const dir = join(tmp, "tree");
    tree = dir;
    await git(worktreePath, ["worktree", "add", "--detach", dir, mergeBase]);

    const nodeModules = join(worktreePath, "node_modules");
    if (await exists(nodeModules)) {
      await symlink(nodeModules, join(dir, "node_modules"), "dir");
    }
    await Promise.all(
      testFiles.map(async (path) => {
        const dest = join(dir, path);
        await mkdir(dirname(dest), { recursive: true });
        await copyFile(join(worktreePath, path), dest);
      }),
    );

    const results = await runChecks(dir, checks, {
      env: oldCodeEnv(options.env ?? process.env),
      signal: options.signal,
    });
    if (results.length === checks.length && results.every((result) => result.passed)) {
      return { kind: "proves-nothing", testFiles };
    }
    return { kind: "distinguishes" };
  } catch (error) {
    return { kind: "unavailable", reason: errorMessage(error) };
  } finally {
    // Neither git nor rm follows the node_modules symlink, so the ticket's own
    // dependencies survive. A prune is only needed when the remove failed: it
    // touches every worktree's entry, not just this one.
    const removed = tree
      ? await git(worktreePath, ["worktree", "remove", "--force", tree]).then(
          () => true,
          () => false,
        )
      : true;
    if (tmp) await rm(tmp, { recursive: true, force: true }).catch(() => {});
    if (!removed) await git(worktreePath, ["worktree", "prune"]).catch(() => {});
  }
}

/**
 * The environment the checks run in on the old code. pnpm checks a project's
 * dependencies before `pnpm test`; in the temporary tree the linked
 * node_modules does not match its path, so pnpm sets out to reinstall, starting
 * by removing the modules directory — the ticket's own, through the link. With
 * no TTY it aborts and the check fails for the wrong reason; with CI set it
 * would not ask. So the check is off, and CI is cleared as a second guard.
 */
export function oldCodeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = {
    ...env,
    pnpm_config_verify_deps_before_run: "false",
    npm_config_verify_deps_before_run: "false",
  };
  delete next.CI;
  return next;
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
  });
  return String(stdout);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
