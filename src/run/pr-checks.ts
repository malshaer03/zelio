import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const GH_TIMEOUT_MS = 15_000;

export type PullRequestCheckState = "passing" | "failing" | "pending";

export interface PullRequestCheck {
  name: string;
  state: PullRequestCheckState;
  /** GitHub's link to the check's run, when it has one. */
  link: string | null;
}

/**
 * The bucket `gh` files each check under. A bucket this board does not know is
 * not guessed at: the whole list is refused instead.
 */
const BUCKETS = new Map<string, PullRequestCheckState>([
  ["pass", "passing"],
  ["skipping", "passing"],
  ["fail", "failing"],
  ["cancel", "failing"],
  ["pending", "pending"],
]);

/**
 * Every check GitHub reports on the recorded pull request. `gh` exits non-zero
 * while a check is failing or pending, but it still prints the list, so the
 * output is read from the error as well as from a clean exit.
 *
 * `null` means the checks could not be read: no `gh`, no login, no network,
 * output that does not parse, or a check the board cannot classify. A read that
 * failed is not a list of zero checks.
 */
export async function readPullRequestChecks(
  path: string,
  prUrl: string,
  ghCommand = "gh",
): Promise<PullRequestCheck[] | null> {
  // Never let an empty value or a branch name select the checkout's PR.
  if (!/^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/[1-9]\d*\/?$/.test(prUrl)) return null;
  const output = await checksOutput(path, prUrl, ghCommand);
  if (output === null) return null;
  let body: unknown;
  try {
    body = JSON.parse(output);
  } catch {
    return null;
  }
  if (!Array.isArray(body)) return null;

  const checks: PullRequestCheck[] = [];
  for (const item of body as Array<Record<string, unknown> | null>) {
    const name = typeof item?.name === "string" ? item.name : "";
    const state = typeof item?.bucket === "string" ? BUCKETS.get(item.bucket) : undefined;
    if (!name || !state) return null;
    checks.push({
      name,
      state,
      link: typeof item?.link === "string" && item.link ? item.link : null,
    });
  }
  return checks;
}

async function checksOutput(
  path: string,
  prUrl: string,
  ghCommand: string,
): Promise<string | null> {
  const args = ["pr", "checks", prUrl, "--json", "name,state,link,bucket"];
  try {
    const { stdout } = await exec(ghCommand, args, { cwd: path, timeout: GH_TIMEOUT_MS });
    return String(stdout);
  } catch (cause) {
    // A failing or pending check exits non-zero with the list still on stdout.
    const stdout = (cause as { stdout?: unknown }).stdout;
    return typeof stdout === "string" || Buffer.isBuffer(stdout) ? String(stdout) : null;
  }
}
