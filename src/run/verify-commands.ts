import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { resolve } from "node:path";

import type { VerifyCheck } from "./finish.js";

/**
 * A verify command whose program does not exist fails every round for a
 * reason no change can fix: a card whose check said `ppnm test …` spent a
 * developer's rounds and a lead consult before anyone noticed. The program is
 * checked when the card is saved, the way the board will run it: the same PATH
 * and, for a path like `./scripts/check.sh`, the same checkout.
 *
 * Only the program is checked. Whether `pnpm <script>` names a real script
 * depends on pnpm's own rules (scripts, binaries, built-in commands), and a
 * wrong guess there would refuse a card that runs.
 */

/** The program a shell command line starts with, after any `NAME=value` prefixes. */
export function programOf(command: string): string | null {
  for (const token of command.trim().split(/\s+/)) {
    if (!token) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
    const bare = token.replace(/^["']|["']$/g, "");
    return bare || null;
  }
  return null;
}

/**
 * The program that cannot run, or null when it can (or cannot be judged). A
 * program with a slash is a file in the checkout; anything else is looked up
 * the way `sh` would, so builtins such as `test` and `cd` count as found.
 */
export function missingProgram(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const program = programOf(command);
  if (!program) return null;
  if (program.includes("/")) {
    try {
      accessSync(resolve(cwd, program), constants.X_OK);
      return null;
    } catch {
      return program;
    }
  }
  try {
    execFileSync("sh", ["-c", 'command -v "$1" >/dev/null 2>&1', "sh", program], {
      cwd,
      env,
      stdio: "ignore",
      timeout: 5_000,
    });
    return null;
  } catch {
    return program;
  }
}

/** Why the first check that cannot run is refused, or null when every one can. */
export function unrunnableCheck(
  checks: readonly VerifyCheck[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  for (const check of checks) {
    const program = missingProgram(check.command, cwd, env);
    if (program) {
      return `Verify command "${check.command}" cannot run: "${program}" is not a command on this machine. Fix its spelling or pick a command the repository has.`;
    }
  }
  return null;
}
