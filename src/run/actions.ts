import type { ActionState, AgentAction } from "./types.js";

/**
 * The activity trace both agents share. A run is a sequence of tool calls, and
 * a row per call is the part a person can act on: what it touched, whether it
 * worked, and what it said when it did not. Raw output is not a surface; it is
 * evidence attached to the failed row that produced it.
 */

/** Bounded, because a turn that ran for ten minutes is not ten minutes of rows. */
export const MAX_ACTIONS = 12;

/** The tail of a failed call is enough to name the cause; the head is context. */
export const MAX_ACTION_OUTPUT = 1200;

/** A row names the tests that broke, not every assertion in the file. */
export const MAX_FAILED_TESTS = 5;

/** Enough of the failure body to see the assertion, not the whole stack. */
export const MAX_TEST_EXCERPT = 400;

/** Long paths and commands are clipped: a trace row is one line, not a paragraph. */
export const clip = (value: string, max: number): string => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * One test named out of a failed call's output. The name is the selector vitest
 * printed; the excerpt is the assertion body that follows it, so the row says
 * which test broke and why without printing the log.
 */
export interface FailedTest {
  name: string;
  excerpt: string;
}

/** Color codes are not part of a test's name. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/**
 * Vitest names a failing test on a `FAIL` line (default reporter) or a `×` line
 * (verbose one). Both carry the file and the test path; a tsc error carries
 * neither, which is how a compiler failure stays a plain failed row.
 */
const FAILURE_LINE = /^\s*(?:FAIL|×|✗|✕)\s+(\S.*)$/;

const excerpt = (lines: string[]): string => {
  const body = lines.join("\n").trim();
  return body.length > MAX_TEST_EXCERPT ? `${body.slice(0, MAX_TEST_EXCERPT - 1)}…` : body;
};

/**
 * The tests a failed call named, in the order the reporter printed them. Only
 * the harness's failed state reaches this function with output at all, so a
 * `done` row full of failure-looking prose is never marked.
 */
export function failedTests(output?: string): FailedTest[] {
  const body = output?.replace(ANSI, "").trim();
  if (!body) return [];
  const lines = body.split(/\r?\n/);
  const found: FailedTest[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < lines.length; index += 1) {
    const match = FAILURE_LINE.exec(lines[index] ?? "");
    if (!match) continue;
    const name = clip((match[1] ?? "").replace(/\s+\d+(?:\.\d+)?m?s$/, ""), 160);
    if (!name || seen.has(name)) continue;

    const following: string[] = [];
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next] ?? "";
      if (FAILURE_LINE.test(line)) break;
      // The body ends at the reporter's blank separator; the run summary that
      // follows is not this test's excerpt.
      if (!line.trim() && following.length > 0) break;
      following.push(line);
      if (following.join("\n").length >= MAX_TEST_EXCERPT) break;
    }

    const detail = excerpt(following);
    if (!detail) continue;
    seen.add(name);
    found.push({ name, excerpt: detail });
    if (found.length >= MAX_FAILED_TESTS) break;
  }

  return found;
}

/**
 * A ticket command usually opens with `cd <worktree> &&` or `cd <worktree>;`.
 * The worktree is already implied by the ticket, so drop it and keep the rest.
 */
export const stripWorktreeCd = (command: string): string =>
  command
    .trim()
    .replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/, "")
    .trim();

const text = (args: unknown, ...keys: string[]): string => {
  const fields = (args ?? {}) as Record<string, unknown>;
  for (const key of keys) {
    if (typeof fields[key] === "string") return fields[key] as string;
  }
  return "";
};

/**
 * The tool's short name. An unknown tool keeps its own name, title-cased: the
 * row still says what ran, and inventing a friendlier word would be a guess.
 */
export function actionName(tool: string | null): string {
  if (!tool) return "Think";
  const words = tool.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Tool";
}

/**
 * What the call touched, in the tool's own terms: the command for a shell, the
 * path for a file, the query for a search. Empty when the harness gave nothing
 * worth showing, and the row then falls back to its label.
 */
export function actionDetail(tool: string, args: unknown): string {
  switch (tool) {
    case "read":
    case "edit":
    case "write":
      return clip(text(args, "path", "file_path"), 120);
    case "bash":
      return clip(stripWorktreeCd(text(args, "command")), 160);
    case "grep":
      return clip(text(args, "pattern", "query"), 120);
    case "find":
      return clip(text(args, "pattern"), 120);
    case "ls":
      return clip(text(args, "path") || ".", 120);
    case "web_search":
      return clip(text(args, "query", "q"), 120);
    case "web_fetch": {
      const url = text(args, "url");
      if (!url) return "";
      try {
        return clip(new URL(url).host, 120);
      } catch {
        return clip(url, 120);
      }
    }
    default:
      return "";
  }
}

/**
 * The raw file a file-tool call names, unclipped, so two reads of one file can
 * be matched. Null for every other tool and for a file tool with no path.
 */
export function actionPath(tool: string, args: unknown): string | null {
  switch (tool) {
    case "read":
    case "edit":
    case "write": {
      const path = text(args, "path", "file_path").trim();
      return path || null;
    }
    default:
      return null;
  }
}

/**
 * Tool results arrive as `content` parts. Only text is useful on the board, and
 * a huge result is cut from the head: the last lines are what just happened.
 */
export function toolResultText(result: unknown, max = 8_000): string {
  const content = (result as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return "";
  const body = content
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const { type, text: value } = part as { type?: unknown; text?: unknown };
      return type === "text" && typeof value === "string" ? value : "";
    })
    .join("");
  return body.length > max ? body.slice(-max) : body;
}

let sequence = 0;

/**
 * Correlated calls may run in parallel. Adapters without call IDs retain the
 * legacy sequential behavior, closing the preceding row before starting one.
 */
export function startAction(
  actions: AgentAction[],
  start: { tool: string; label: string; detail?: string; startedAt?: number; callId?: string },
): AgentAction[] {
  const startedAt = start.startedAt ?? Date.now();
  const closed = start.callId
    ? actions
    : finishAction(actions, { endedAt: startedAt, isError: false });
  const action: AgentAction = {
    id: start.callId ?? `action-${++sequence}`,
    tool: start.tool,
    name: actionName(start.tool),
    detail: start.detail || "",
    label: start.label,
    state: "running",
    startedAt,
  };
  return [...closed, action].slice(-MAX_ACTIONS);
}

/**
 * Close the correlated row, or the latest legacy row. Only a failure keeps output: everything else is already
 * said by the row itself, and a trace that carries every file body is a tail
 * with extra steps.
 */
export function finishAction(
  actions: AgentAction[],
  end: { endedAt?: number; isError: boolean; output?: string; callId?: string },
): AgentAction[] {
  const index = actions.findLastIndex(
    (action) => action.state === "running" && (!end.callId || action.id === end.callId),
  );
  if (index === -1) return actions;
  const action = actions[index];
  if (!action) return actions;

  const output =
    end.isError && end.output?.trim() ? end.output.trim().slice(-MAX_ACTION_OUTPUT) : "";
  const next = actions.slice();
  next[index] = {
    ...action,
    state: end.isError ? "failed" : "done",
    endedAt: end.endedAt ?? Date.now(),
    ...(output ? { output } : {}),
  };
  return next;
}

/**
 * A run or turn that ends with a call still live is saying the process is gone,
 * not that the call finished. The caller names the honest state — cancelled for
 * a stop, failed for a process that died mid-call — and the row stops claiming
 * to be running.
 */
export function closeActions(
  actions: AgentAction[],
  state: ActionState,
  endedAt = Date.now(),
  output?: string,
): AgentAction[] {
  const next = actions.map((action) => {
    if (action.state !== "running") return action;
    const evidence =
      state === "failed" && output?.trim() ? output.trim().slice(-MAX_ACTION_OUTPUT) : "";
    return {
      ...action,
      state,
      endedAt,
      ...(evidence ? { output: evidence } : {}),
    };
  });
  return next;
}

/**
 * The board's own Verify checks as trace rows, after the agent's calls. A check
 * the board stopped at its time limit is `timed_out`, not `failed`: the two need
 * different fixes, and a row that says "failed" for a slow file sends the
 * developer hunting for a broken test that does not exist.
 */
export function checkActions(
  actions: AgentAction[],
  results: {
    label: string;
    command: string;
    passed: boolean;
    timedOut: boolean;
    output: string;
    durationMs: number;
  }[],
  endedAt = Date.now(),
): AgentAction[] {
  const rows = results.map((result): AgentAction => {
    const state: ActionState = result.passed ? "done" : result.timedOut ? "timed_out" : "failed";
    const output = result.passed ? "" : result.output.trim().slice(-MAX_ACTION_OUTPUT);
    return {
      id: `check-${++sequence}`,
      tool: "check",
      name: "Check",
      detail: result.command,
      label: result.label,
      state,
      startedAt: endedAt - result.durationMs,
      endedAt,
      ...(output ? { output } : {}),
    };
  });
  return [...actions, ...rows].slice(-MAX_ACTIONS);
}
