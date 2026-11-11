import { stripWorktreeCd } from "./actions.js";

/**
 * The shell file-readers a developer run must not spend a turn on.
 *
 * The prompt already says to read and search with the tools; a prompt is a
 * suggestion, and an agent that pipes `sed` over a file costs a trace row with
 * the whole file inside it. `read`, `grep`, `find` and `ls` are on the run's
 * tool allowlist, so every one of these names has a cheaper, bounded answer.
 */
export const SHELL_READERS = [
  "cat",
  "find",
  "grep",
  "head",
  "ls",
  "rg",
  "sed",
  "tail",
  "wc",
] as const;

/** The extension file Pi loads for a developer run. */
export const BASH_GUARD_EXTENSION = new URL("./bash-guard.js", import.meta.url);

const READER_NAME = new Set<string>(SHELL_READERS);

/**
 * The refusal is the agent's next instruction, not a scolding: name the tools
 * that do the job and the run recovers on its next call.
 */
function bashGuardRefusal(reader: string): string {
  return (
    `zelio: \`${reader}\` is blocked in the developer bash tool. ` +
    "Use the read tool for a file body, grep to search the repo, find to locate a path, and ls to list a directory."
  );
}

const QUOTES = new Set(["'", '"']);

/**
 * Split a command line into the simple commands it runs. `&&`, `|`, `;` and a
 * newline are four ways of putting two commands on one line, and each half is
 * checked on its own: `cd src && grep -rn foo .` reads.
 *
 * Quotes are tracked so an operator or a reader name inside an argument stays
 * text — `git commit -m "grep fix"` is a commit, not a search.
 */
function commandSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote = "";
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    if (quote) {
      current += char;
      if (char === quote) quote = "";
      continue;
    }
    if (QUOTES.has(char)) {
      quote = char;
      current += char;
      continue;
    }
    if (char === "\\") {
      current += char + (command[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (char === ";" || char === "&" || char === "|" || char === "\n") {
      segments.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  segments.push(current);
  return segments;
}

/** The words of one simple command, unquoted, so `"grep"` is the word `grep`. */
function words(segment: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote = "";
  const flush = () => {
    if (!current) return;
    parts.push(current);
    current = "";
  };
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index] ?? "";
    if (quote) {
      current += char;
      if (char === quote) quote = "";
      continue;
    }
    if (QUOTES.has(char)) {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      flush();
      continue;
    }
    current += char;
  }
  flush();
  return parts;
}

/** `FOO=bar grep …` still runs grep, and the assignment is not the command. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Words that only introduce the command after them. */
const LEAD_INS = new Set([
  "sudo",
  "command",
  "builtin",
  "exec",
  "env",
  "nohup",
  "time",
  "then",
  "do",
  "else",
  "!",
  "{",
  "(",
]);

/** The command a segment runs, once assignments and lead-ins are stepped over. */
function commandWord(segment: string): string {
  for (const part of words(segment)) {
    if (ASSIGNMENT.test(part) || LEAD_INS.has(part)) continue;
    return part;
  }
  return "";
}

/**
 * The refusal for a bash command that shell-reads, or null when the command is
 * something else.
 *
 * Only a bare reader name in command position counts: a reader run from a path,
 * or hidden behind `awk`, `rg`, `xargs` or `bash -c`, is a wrapped read and out
 * of scope.
 *
 * The judgement is made here, on the command the agent wrote, and not by putting
 * shims on the run's `PATH`. Shims look like the stronger refusal and are not:
 * every process the run starts inherits that `PATH`, and the launchers the run
 * depends on are themselves shell scripts that read through these very names —
 * pnpm's own shim computes its install path with `sed`, so `pnpm check` died
 * before it ran. A run that cannot run its check never reaches its status.
 */
export function bashGuardReason(command: string): string | null {
  for (const segment of commandSegments(stripWorktreeCd(command))) {
    const word = commandWord(segment);
    if (word && READER_NAME.has(word)) return bashGuardRefusal(word);
  }
  return null;
}

/** The refusal text the guard returns, as the tool output that reports it. */
const REFUSAL_OUTPUT = /^zelio: `([^`]+)` is blocked in the developer bash tool\./;

/**
 * The reader a guard refusal names, or null when the output is anything else.
 * Used to recognise a blocked call in a finished run, so the board can count
 * guard blocks without the guard having to report them separately.
 */
export function bashGuardBlockedReader(output: string | null | undefined): string | null {
  const match = REFUSAL_OUTPUT.exec(output?.trim() ?? "");
  return match?.[1] ?? null;
}

export interface BashGuardToolCall {
  toolName: string;
  input?: Record<string, unknown>;
}

export type BashGuardDecision = { block: true; reason: string } | undefined;

export interface BashGuardExtensionApi {
  on(event: "tool_call", handler: (event: BashGuardToolCall) => Promise<BashGuardDecision>): void;
}

/**
 * Pi loads this as an extension before a developer run starts. The hook fires
 * before the bash tool executes, so a shell read is blocked at the tool layer
 * instead of being executed and then hidden from the board's trace.
 */
export function registerBashGuard(pi: BashGuardExtensionApi): void {
  pi.on("tool_call", async (event) => {
    if (event.toolName !== "bash") return undefined;
    const command = event.input?.command;
    if (typeof command !== "string") return undefined;
    const reason = bashGuardReason(command);
    return reason ? { block: true, reason } : undefined;
  });
}

export default registerBashGuard;
