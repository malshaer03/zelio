/**
 * A developer often runs a Verify command as `pnpm test x 2>&1 | tail -15` to
 * keep the transcript short. The shell then reports the exit code of `tail`, so
 * the call reads as passed whatever the tests did, and the command no longer
 * matches the Verify command the board waits for. This module undoes both: it
 * finds the command under an output-only filter, and reads the result from the
 * test runner's own summary instead of from the pipe's exit code.
 */

/** `2>&1`, then one or more `| tail …`, `| head …` or `| grep …` stages. */
const FILTER_TAIL = /\s*(?:2>&1\s*)?((?:\|\s*(?:tail|head|grep)\b[^|;&`$()]*)+)$/;

/**
 * The command under an output-only filter, or null when there is no filter or
 * the part before it is itself a pipeline or a command list.
 */
export function unpipedCommand(command: string): string | null {
  const match = FILTER_TAIL.exec(command);
  if (!match || match.index === 0) return null;
  const base = command
    .slice(0, match.index)
    .replace(/\s*2>&1\s*$/, "")
    .trim();
  if (!base || /[|;&`]|\$\(/.test(base)) return null;
  return base;
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/**
 * What a test runner's summary says: `passed` when it printed a passing count
 * and no failing one, `failed` when it printed a failing count, and null when
 * the output carries no summary (a filter cut it, or the command is not a test
 * runner). Null never counts as a pass.
 */
export function summaryOutcome(output: string | undefined): "passed" | "failed" | null {
  const body = output?.replace(ANSI, "") ?? "";
  const summary = body.split(/\r?\n/).filter((line) => /^\s*(?:Test Files|Tests)\s+\S/.test(line));
  if (summary.length === 0) return null;
  if (summary.some((line) => /\b\d+\s+failed\b/.test(line))) return "failed";
  return summary.some((line) => /^\s*Tests\s+.*\b\d+\s+passed\b/.test(line)) ? "passed" : null;
}

/**
 * A finished piped call, read as the command it filtered. Null when the call is
 * not a filtered command or its output does not say how the tests went.
 */
export function pipedEvidence(
  command: string,
  output: string | undefined,
  isError: boolean,
): { command: string; outcome: "passed" | "failed" } | null {
  const base = unpipedCommand(command);
  if (!base) return null;
  if (isError) return { command: base, outcome: "failed" };
  const outcome = summaryOutcome(output);
  return outcome ? { command: base, outcome } : null;
}
