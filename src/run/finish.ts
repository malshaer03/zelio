import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 15_000;
const GH_TIMEOUT_MS = 30_000;
const PUSH_TIMEOUT_MS = 60_000;
const ERROR_TAIL_CHARS = 1_000;
const KILL_GRACE_MS = 1_000;
/** How long one Verify check may run before the board stops it and calls it timed out. */
export const CHECK_TIMEOUT_MS = 240_000;
const SECRET_EXAMPLES = new Set([".env.example", ".env.sample", ".env.template"]);

export interface VerifyCheck {
  label: string;
  command: string;
}

export interface CheckResult {
  label: string;
  command: string;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  /** Combined stdout and stderr, the last `maxOutput` characters. */
  output: string;
  durationMs: number;
  /** The first run failed and the rerun passed, so the check counts as passed. */
  flaky?: boolean;
}

export interface RunChecksOptions {
  timeoutMs?: number;
  maxOutput?: number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Retry a nonzero exit once. Timeouts and cancellations return immediately. */
  rerunFailed?: boolean;
}

/**
 * Runs the checks one after another in `cwd` and stops at the first one that
 * fails, so later checks never run against a tree already known to be broken.
 * A check that cannot start is a failed result, never a thrown error.
 */
export async function runChecks(
  cwd: string,
  checks: VerifyCheck[],
  options: RunChecksOptions = {},
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    let result = await runCheck(cwd, check, options);
    if (
      !result.passed &&
      options.rerunFailed &&
      !result.timedOut &&
      !options.signal?.aborted &&
      result.exitCode !== null
    ) {
      const rerun = await runCheck(cwd, check, options);
      result = { ...rerun, flaky: rerun.passed };
    }
    results.push(result);
    if (!result.passed) break;
  }
  return results;
}

/**
 * A fingerprint of the ticket's uncommitted work: tracked changes, the status
 * listing, and the bytes of every untracked file. Two equal fingerprints mean
 * the developer left the work exactly as it was. Null when it cannot be read,
 * which callers must treat as changed, never as unchanged.
 */
export async function worktreeFingerprint(cwd: string): Promise<string | null> {
  try {
    const status = await git(cwd, ["status", "--porcelain", "-z", "--untracked-files=all"]);
    const hash = createHash("sha256");
    hash.update(await git(cwd, ["diff", "HEAD", "--binary"]));
    hash.update(status);
    for (const entry of status.split("\0")) {
      if (!entry.startsWith("?? ")) continue;
      hash.update(await readFile(join(cwd, entry.slice(3))).catch(() => "missing"));
    }
    return hash.digest("hex");
  } catch {
    return null;
  }
}

function runCheck(
  cwd: string,
  check: VerifyCheck,
  options: RunChecksOptions,
): Promise<CheckResult> {
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  const maxOutput = options.maxOutput ?? 4_000;
  const env = options.env ?? process.env;
  const started = Date.now();

  return new Promise((resolve) => {
    let output = "";
    let exitCode: number | null = null;
    let timedOut = false;
    let aborted = false;
    let failedToStart = false;
    let settled = false;
    let child: ChildProcess;
    let timer: NodeJS.Timeout | undefined;
    let fallback: NodeJS.Timeout | undefined;

    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(fallback);
      options.signal?.removeEventListener("abort", onAbort);
      if (aborted) output += "\naborted";
      resolve({
        label: check.label,
        command: check.command,
        passed: !failedToStart && !timedOut && !aborted && exitCode === 0,
        exitCode,
        timedOut,
        output: output.slice(-maxOutput),
        durationMs: Date.now() - started,
      });
    }

    // Kill the whole group so a `sh -c` wrapper cannot leave its children
    // running. If 'close' never arrives (a stuck pipe), finish anyway.
    function kill() {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            /* already gone */
          }
        }
      }
      fallback = setTimeout(finish, KILL_GRACE_MS);
    }

    function onAbort() {
      aborted = true;
      kill();
    }

    if (options.signal?.aborted) {
      aborted = true;
      finish();
      return;
    }

    try {
      child = spawn("/bin/sh", ["-c", check.command], {
        cwd,
        env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      output += `${errorMessage(error)}\n`;
      failedToStart = true;
      finish();
      return;
    }

    const onData = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.length > maxOutput * 2) output = output.slice(-maxOutput);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (error) => {
      output += `${error.message}\n`;
      failedToStart = true;
      finish();
    });
    child.on("close", (code) => {
      exitCode = code;
      finish();
    });

    timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    options.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The text the developer agent reads when checks fail: one block per failed
 * check, with its exit code or timeout and its output. Empty when all passed.
 */
export function failureReport(results: CheckResult[]): string {
  return results
    .filter((result) => !result.passed)
    .map((result) => {
      // A timeout is not a failing test: the board stopped a check that was
      // still running, and the report says so instead of calling it failed.
      const how = result.timedOut
        ? `timed out after ${(result.durationMs / 1000).toFixed(1)}s`
        : result.exitCode === null
          ? "did not finish"
          : `failed (exit code ${result.exitCode})`;
      const fence = result.output.includes("```") ? "````" : "```";
      return `Check "${result.label}" ${how}: ${result.command}\n\n${fence}text\n${result.output}\n${fence}`;
    })
    .join("\n\n");
}

/**
 * Paths a ticket commit must never carry: env files with secrets, key
 * material, and the board's own state directory. Example env files are fine.
 */
export function isSecretPath(path: string): boolean {
  const segments = path.split(/[\\/]/).filter(Boolean);
  const name = segments[segments.length - 1] ?? "";
  if (segments.includes(".zelio")) return true;
  if (name === ".env" || (name.startsWith(".env.") && !SECRET_EXAMPLES.has(name))) return true;
  if (/\.(pem|key|p12|pfx)$/.test(name)) return true;
  return /^id_(rsa|ed25519|ecdsa)/.test(name);
}

export interface CommitResult {
  committed: boolean;
  /** HEAD after the attempt, or null when the checkout cannot answer. */
  head: string | null;
  /** Secret-looking paths that were staged, unstaged again, and left alone. */
  refused: string[];
  /** The tail of git's stderr when the commit was attempted and failed. */
  error: string | null;
}

/**
 * Stages everything except secret-looking files and commits what is left. The
 * refused files stay untracked in the working tree, so the person can decide
 * about them; nothing here ever pushes them.
 */
export async function commitTicketWork(cwd: string, message: string): Promise<CommitResult> {
  const refused: string[] = [];
  try {
    await git(cwd, ["add", "-A"]);
    const staged = (await git(cwd, ["diff", "--cached", "--name-only", "-z"]))
      .split("\0")
      .filter(Boolean);
    for (const path of staged) {
      if (!isSecretPath(path)) continue;
      await git(cwd, ["reset", "-q", "--", path]);
      refused.push(path);
    }
    if (staged.every((path) => refused.includes(path))) {
      return { committed: false, head: await headOf(cwd), refused, error: null };
    }

    // Keep the repo's own identity when it has one; the fallback only fills in
    // what a fresh machine lacks.
    const hasIdentity = await git(cwd, ["config", "user.email"]).then(
      (value) => value.trim() !== "",
      () => false,
    );
    const identity = hasIdentity
      ? []
      : ["-c", "user.name=zelio", "-c", "user.email=zelio@localhost"];
    await git(cwd, [...identity, "commit", "-m", message]);
    return { committed: true, head: await headOf(cwd), refused, error: null };
  } catch (error) {
    return {
      committed: false,
      head: await headOf(cwd),
      refused,
      error: tail(errorText(error), ERROR_TAIL_CHARS),
    };
  }
}

/**
 * Whether the ticket has work to commit or commits past its base. The base is
 * the remote's default branch when it resolves, else the local main. With no
 * base to compare against, a checkout that has a HEAD counts as changed, so an
 * unknown base never blocks the board. Never throws.
 */
export async function hasTicketChanges(cwd: string, base?: string): Promise<boolean> {
  try {
    // A refused secret is never committed, so it is not a change the ticket can ship.
    const changed = (await git(cwd, ["status", "--porcelain", "-z", "--untracked-files=all"]))
      .split("\0")
      .filter((entry) => entry.length > 3)
      .map((entry) => entry.slice(3))
      .some((path) => !isSecretPath(path));
    if (changed) return true;
    const ref = base ?? (await baseRef(cwd));
    if (!ref) return (await headOf(cwd)) !== null;
    const count = await git(cwd, ["rev-list", "--count", `${ref}..HEAD`]);
    return Number(count.trim()) > 0;
  } catch {
    return (await headOf(cwd)) !== null;
  }
}

export interface TicketDiff {
  diff: string;
  /** The merge-base the diff starts from; null when the ticket has no base. */
  base: string | null;
}

/**
 * The ticket's diff since it branched from its base (the merge-base), for the
 * lead and the automatic review: commits the base gained since never show, and committed and uncommitted
 * tracked changes both show. The base is the ref whose fork point with HEAD is
 * nearest, so a local main carrying an unpushed commit is not mistaken for the
 * remote's older tip. Untracked files are named, never read, and
 * secret-looking paths are left out of both. Truncated to `maxChars`, with the
 * untracked list kept at the end. Never throws; an error reads as no diff.
 */
export async function ticketDiffWithBase(cwd: string, maxChars = 12_000): Promise<TicketDiff> {
  try {
    // Compare with where the ticket branched, not the base's tip: a commit that
    // lands on the base after the branch was cut would otherwise read as this
    // ticket reverting it, and a reviewer would ask the developer to undo a
    // change it never made.
    const ref = await baseRef(cwd);
    const base = ref ? (await git(cwd, ["merge-base", "HEAD", ref])).trim() || null : null;
    const start = base ?? "HEAD";
    const status = await git(cwd, ["status", "--porcelain", "-z", "--untracked-files=all"]);
    const untracked = status
      .split("\0")
      .filter((entry) => entry.startsWith("?? "))
      .map((entry) => entry.slice(3))
      .filter((path) => !isSecretPath(path));
    const tracked = (await git(cwd, ["diff", "--name-only", "-z", start]))
      .split("\0")
      .filter(Boolean)
      .filter((path) => !isSecretPath(path));
    const diff = tracked.length === 0 ? "" : await git(cwd, ["diff", start, "--", ...tracked]);

    const marker = "\n… (diff truncated)";
    const listing = untracked.length ? `Untracked: ${untracked.slice(0, 50).join(", ")}` : "";
    const room = Math.max(0, maxChars - listing.length - marker.length - 1);
    const body = diff.length > room ? `${diff.slice(0, room)}${marker}` : diff;
    return { diff: [body.trimEnd(), listing].filter(Boolean).join("\n"), base };
  } catch {
    return { diff: "", base: null };
  }
}

export async function ticketDiff(cwd: string, maxChars = 12_000): Promise<string> {
  return (await ticketDiffWithBase(cwd, maxChars)).diff;
}

/**
 * The base the ticket is compared with: of `origin/<default>`, local `main`
 * and `master`, the one whose fork point with HEAD is nearest. A local main
 * can carry a commit the remote has not received; preferring the remote then
 * would put that commit in the ticket's diff, so the nearer fork point wins
 * and the remote only breaks a tie.
 */
export async function baseRef(cwd: string): Promise<string | null> {
  const name = await defaultBase(cwd, "origin");
  const candidates = [...new Set([`origin/${name}`, "main", "master"])];
  let best: { ref: string; ahead: number } | null = null;
  for (const candidate of candidates) {
    const base = await git(cwd, ["merge-base", "HEAD", candidate]).then(
      (value) => value.trim(),
      () => "",
    );
    if (!base) continue;
    const ahead = await git(cwd, ["rev-list", "--count", `${base}..HEAD`]).then(
      (value) => Number(value.trim()),
      () => Number.NaN,
    );
    if (!Number.isFinite(ahead)) continue;
    if (best === null || ahead < best.ahead) best = { ref: candidate, ahead };
  }
  return best?.ref ?? null;
}

export interface PublishResult {
  pushed: boolean;
  prUrl: string | null;
  error: string | null;
}

/**
 * Pushes the ticket branch and makes sure a pull request exists for it. A push
 * failure means nothing was published; a `gh` failure after a good push means
 * the branch is on the remote and only the PR is missing.
 */
export async function publishBranch(
  cwd: string,
  branch: string,
  pr: { title: string; body: string },
  options: { gh?: string; remote?: string; base?: string; timeoutMs?: number } = {},
): Promise<PublishResult> {
  const remote = options.remote ?? "origin";
  try {
    await git(cwd, ["push", "-u", remote, branch], options.timeoutMs ?? PUSH_TIMEOUT_MS);
  } catch (error) {
    return {
      pushed: false,
      prUrl: null,
      error: tail(redactCredentials(errorText(error)), ERROR_TAIL_CHARS),
    };
  }
  try {
    const prUrl = await pullRequestUrl(cwd, branch, pr, { ...options, remote });
    return { pushed: true, prUrl, error: null };
  } catch (error) {
    return {
      pushed: true,
      prUrl: null,
      error: `pull request: ${tail(redactCredentials(errorText(error)), ERROR_TAIL_CHARS)}`,
    };
  }
}

async function pullRequestUrl(
  cwd: string,
  branch: string,
  pr: { title: string; body: string },
  options: { gh?: string; remote?: string; base?: string },
): Promise<string> {
  const gh = options.gh ?? "gh";
  const env = { ...process.env, GH_PROMPT_DISABLED: "1" };
  const existing = await execFileAsync(
    gh,
    ["pr", "view", branch, "--json", "url", "--jq", ".url"],
    { cwd, env, timeout: GH_TIMEOUT_MS },
  ).then(
    ({ stdout }) => urlIn(String(stdout)),
    () => null,
  );
  if (existing) return existing;

  const dir = await mkdtemp(join(tmpdir(), "zelio-pr-"));
  try {
    const bodyFile = join(dir, "body.md");
    await writeFile(bodyFile, pr.body, "utf8");
    const base = options.base ?? (await defaultBase(cwd, options.remote ?? "origin"));
    const { stdout } = await execFileAsync(
      gh,
      [
        "pr",
        "create",
        "--head",
        branch,
        "--base",
        base,
        "--title",
        pr.title,
        "--body-file",
        bodyFile,
      ],
      { cwd, env, timeout: GH_TIMEOUT_MS },
    );
    const url = urlIn(String(stdout));
    if (!url) throw new Error("gh did not print a pull request URL");
    return url;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The remote's default branch, read from its HEAD ref; "main" when unknown. */
async function defaultBase(cwd: string, remote: string): Promise<string> {
  const ref = await git(cwd, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`]).then(
    (value) => value.trim(),
    () => "",
  );
  const prefix = `${remote}/`;
  const name = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
  return name || "main";
}

/** Hides credentials that git, gh or a remote URL may have echoed back. */
export function redactCredentials(text: string): string {
  return text
    .replace(/https:\/\/[^\s/]+@/g, "https://***@")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "***")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "***");
}

async function git(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    timeout,
    maxBuffer: 10 * 1024 * 1024,
  });
  return String(stdout);
}

async function headOf(cwd: string): Promise<string | null> {
  return git(cwd, ["rev-parse", "HEAD"]).then(
    (value) => value.trim() || null,
    () => null,
  );
}

function urlIn(text: string): string | null {
  return text.match(/https:\/\/\S+/)?.[0] ?? null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * git and gh put their reason in stderr, but a failing commit or push hook
 * often prints to stdout; both are kept, and the message is the fallback.
 */
export function errorText(error: unknown): string {
  const failed = error as { stderr?: unknown; stdout?: unknown } | null;
  const parts = [failed?.stdout, failed?.stderr]
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .filter(Boolean);
  return parts.length > 0 ? parts.join("\n") : errorMessage(error);
}

export function tail(text: string, length: number): string {
  return text.length > length ? text.slice(-length) : text;
}
