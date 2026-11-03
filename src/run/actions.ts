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

/** Long paths and commands are clipped: a trace row is one line, not a paragraph. */
export const clip = (value: string, max: number): string => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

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
 * Start a row. A tool that started while another still looks live is closed as
 * done first: the harness runs one call at a time, so an unclosed row is stale
 * evidence rather than a second job.
 */
export function startAction(
  actions: AgentAction[],
  start: { tool: string; label: string; detail?: string; startedAt?: number },
): AgentAction[] {
  const startedAt = start.startedAt ?? Date.now();
  const closed = finishAction(actions, { endedAt: startedAt, isError: false });
  const action: AgentAction = {
    id: `action-${++sequence}`,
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
 * Close the live row. Only a failure keeps output: everything else is already
 * said by the row itself, and a trace that carries every file body is a tail
 * with extra steps.
 */
export function finishAction(
  actions: AgentAction[],
  end: { endedAt?: number; isError: boolean; output?: string },
): AgentAction[] {
  const index = actions.findLastIndex((action) => action.state === "running");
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
