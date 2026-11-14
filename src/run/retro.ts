import { spawn } from "node:child_process";

import { bashGuardBlockedReader } from "./bash-guard.js";
import type { CommentActions } from "../db/db.js";
import { clip } from "./actions.js";
import { redactCredentials } from "./finish.js";
import type { AgentAction, RunToolCall } from "./types.js";
import { thinkingArgs } from "./thinking.js";
import type { StageWorkflow } from "./workflow.js";

/**
 * A manager reads one finished run and proposes a better standing instruction.
 *
 * The developer cannot be the judge of its own run: it will explain the loop it
 * ran as diligence. So this is a separate, read-only pass over the evidence the
 * run actually left — commands, durations, failures — and its only output is a
 * note on that ticket. A person copies what helps; nothing here touches a workflow.
 */

/**
 * Who a waste signal points at. `repo-instructions` is the repo's own guidance
 * or commands producing the waste (a refused reader, a re-read, a failing
 * format check); `zelio` is the shape of the run the board allowed (length).
 */
export type WasteCause = "repo-instructions" | "zelio";

export interface WasteSignal {
  text: string;
  cause: WasteCause;
}

/** Reads of one file with no edit in between, from this many, are a loop. */
const REPEATED_READS = 3;

/**
 * Every waste signal a run shows, each with its cause. `calls` is the run's
 * full recorded history; without it the signals read only the bounded trace.
 */
export function wasteSignalDetails(
  actions: AgentAction[],
  durationMs = 0,
  calls?: readonly RunToolCall[],
): WasteSignal[] {
  const signals: WasteSignal[] = [];
  const history = calls && calls.length > 0 ? calls : null;

  // The full history has every call; the trace keeps only the last twelve.
  const failedCount = history
    ? history.filter((call) => call.state === "failed").length
    : actions.filter((action) => action.state === "failed").length;
  if (failedCount >= 2) {
    signals.push({ text: `${failedCount} commands failed`, cause: "repo-instructions" });
  }

  const commands = new Map<string, { detail: string; count: number }>();
  for (const action of actions) {
    if (action.tool !== "bash") continue;
    const detail = action.detail.trim();
    if (!detail) continue;
    // The command's head is the unit of repetition: three format checks with
    // different file lists are one loop, not three commands.
    const head = detail.split(/\s+/).slice(0, 3).join(" ");
    const entry = commands.get(head) ?? { detail, count: 0 };
    entry.count += 1;
    commands.set(head, entry);
  }
  for (const entry of commands.values()) {
    if (entry.count >= 3) {
      signals.push({
        text: `ran "${entry.detail}" ${entry.count} times`,
        cause: "repo-instructions",
      });
    }
  }

  const formatChecks = actions.filter(
    (action) => /oxfmt|prettier|fmt:check/.test(action.detail) && action.state === "failed",
  );
  if (formatChecks.length >= 2) {
    signals.push({
      text: `format check failed ${formatChecks.length} times`,
      cause: "repo-instructions",
    });
  }

  if (history) {
    // A read is wasted when the file was already read and nothing changed it
    // since. An edit or write that succeeded starts the count again.
    const current = new Map<string, number>();
    const worst = new Map<string, number>();
    for (const call of history) {
      if (!call.path) continue;
      if (call.tool === "read") {
        const count = (current.get(call.path) ?? 0) + 1;
        current.set(call.path, count);
        worst.set(call.path, Math.max(worst.get(call.path) ?? 0, count));
      } else if ((call.tool === "edit" || call.tool === "write") && call.state === "done") {
        current.delete(call.path);
      }
    }
    for (const [path, count] of worst) {
      if (count < REPEATED_READS) continue;
      signals.push({
        text: `read ${clip(path, 120)} ${count} times with no edit in between`,
        cause: "repo-instructions",
      });
    }

    const blocked = history.filter((call) => call.blocked);
    if (blocked.length > 0) {
      // The refusal names the reader; a call without kept output falls back to
      // the first word of its command.
      const heads = [
        ...new Set(
          blocked.map(
            (call) => bashGuardBlockedReader(call.output) ?? call.detail.split(/\s+/)[0] ?? "",
          ),
        ),
      ].filter(Boolean);
      const named = heads.length > 0 ? ` (${heads.join(", ")})` : "";
      signals.push({
        text: `${blocked.length} shell reads blocked by the guard${named}`,
        cause: "repo-instructions",
      });
    }
  }

  // A run's length counts every call it made, not the trace's last twelve.
  const total = history ? history.length : actions.length;
  if (total >= 20) signals.push({ text: `${total} tool calls in one run`, cause: "zelio" });
  if (durationMs >= 120_000) {
    signals.push({ text: `run took ${Math.round(durationMs / 1000)}s`, cause: "zelio" });
  }

  const unique = new Map<string, WasteSignal>();
  for (const signal of signals) {
    if (!unique.has(signal.text)) unique.set(signal.text, signal);
  }
  return [...unique.values()].slice(0, 8);
}

/** Enough evidence to suggest one edit; below this, silence is cheaper than a guess. */
export function wasteSignals(
  actions: AgentAction[],
  durationMs = 0,
  calls?: readonly RunToolCall[],
): string[] {
  return wasteSignalDetails(actions, durationMs, calls).map((signal) => signal.text);
}

export interface RetroInput {
  ticketId: string;
  /** The harness that produced the run. Retro only speaks pi today. */
  harness: string;
  state: string;
  attempt: number;
  durationMs: number;
  actions: AgentAction[];
  workflow: StageWorkflow;
  /** Deterministic reasons this run is worth a look; never empty in practice. */
  signals: string[];
  /** The cause of each signal, keyed by its text. Absent means the cause is unknown. */
  signalCauses?: Record<string, string>;
}

export interface RetroIssue {
  title: string;
  body: string;
}

export interface RetroResult {
  /** The complete replacement text for the stage's notes. */
  notes: string;
  evidence: string[];
  /** A ready-to-paste instruction for the repo's AGENTS.md or CLAUDE.md. */
  fixPrompt?: string;
  /** An issue draft about the board's own behaviour, with generic evidence only. */
  issue?: RetroIssue;
}

const FIX_PROMPT_MAX = 1200;
const ISSUE_TITLE_MAX = 120;
const ISSUE_BODY_MAX = 2000;

/** Injected by the server; tests and the default both use this shape. */
export type RetroReviewer = (input: RetroInput) => Promise<RetroResult | null>;

const RETRO_PROMPT = `You review one finished developer run for Zelio. Your outputs are proposals only, posted on the ticket for the person to read: a change to the In Progress "How I work" notes, an optional prompt for the repo's own instructions file, and an optional issue draft.

Rules:
- Use only the evidence below. Do not invent commands, files or failures.
- Propose a change only when the evidence shows wasted time, a repeated correction, or a check that is done in several steps when one command would do.
- Return the complete replacement notes, not a diff. Keep every existing instruction that is still true; change the minimum that fixes the waste.
- Never weaken verification: do not remove a test, skip a check, or tell an agent to trust an unverified result. If the only honest advice is "do less checking", return null.
- A command you recommend must already exist in the repo; the evidence shows the scripts it ran.
- The notes stay under 900 characters. Imperative, concrete, no preamble.
- Each signal may carry a cause. "[cause: repo-instructions]" means the repo's own guidance or commands produced the waste. "[cause: zelio]" means the shape of the run the board allowed.
- "fixPrompt": only when a signal has cause repo-instructions. A ready-to-paste instruction, addressed to the user's own coding assistant, to add to the repo's AGENTS.md or CLAUDE.md so the waste does not recur. Build it only from the evidence. At most 1200 characters. Otherwise null.
- "issue": only when a signal has cause zelio, or the guard blocked legitimate work (a "shell reads blocked by the guard" signal). A title of at most 120 characters and a body of at most 2000 characters. The body must contain ONLY generic, repo-agnostic evidence: signal names, counts and tool names. Never file paths, ticket text, diffs or repository names. Otherwise null.

Return exactly one JSON object and nothing else:
{"notes": "the full replacement notes", "evidence": ["the exact command or timing this came from"], "fixPrompt": "the instruction or null", "issue": {"title": "...", "body": "..."} or null}
or {"notes": null, "evidence": [], "fixPrompt": null, "issue": null} when the notes have nothing worth changing.`;

const TIMEOUT_MS = 45_000;

function packet(input: RetroInput): string {
  const commands = input.actions
    .slice(-40)
    .map((action, index) => {
      const seconds = action.endedAt
        ? ((action.endedAt - action.startedAt) / 1000).toFixed(1)
        : "running";
      const state = action.state === "failed" ? "FAILED" : action.state;
      return `${index + 1}. [${state} ${seconds}s] ${action.detail}`;
    })
    .join("\n");

  return [
    `Ticket: ${input.ticketId}`,
    `Run ended: ${input.state} (attempt ${input.attempt})`,
    `Duration: ${Math.round(input.durationMs / 1000)}s, ${input.actions.length} tool calls`,
    "",
    "Signals:",
    ...input.signals.map((signal) => {
      const cause = input.signalCauses?.[signal];
      return cause ? `- ${signal} [cause: ${cause}]` : `- ${signal}`;
    }),
    "",
    "Current notes:",
    input.workflow.notes.trim() || "(empty)",
    "",
    "Additional checks:",
    ...(input.workflow.checks.length > 0
      ? input.workflow.checks.map((check) => `- ${check.label}: ${check.command}`)
      : ["- none configured"]),
    "",
    "Commands this run executed, in order:",
    commands || "(no commands)",
  ].join("\n");
}

/** Cut to a length without flattening lines, unlike `clip`, which is for one-line rows. */
function capText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** A word that names a file or a directory: a slash, a backslash, a home or a drive prefix. */
function looksLikePath(word: string): boolean {
  return (
    word.includes("/") ||
    word.includes("\\") ||
    word.startsWith("~") ||
    /^[A-Za-z]:[\\/]/.test(word)
  );
}

/**
 * Text that leaves the machine as an issue. Credentials are redacted first, then
 * every word that names a path is dropped, then the result is capped.
 */
export function cleanIssueText(text: string, max: number): string {
  const redacted = redactCredentials(text);
  const kept = redacted
    .split("\n")
    .map((line) =>
      line
        .replace(/\S+/g, (word) => (looksLikePath(word) ? "" : word))
        .replace(/[ \t]{2,}/g, " ")
        .trim(),
    )
    .join("\n")
    .trim();
  return capText(kept, max).trim();
}

function cleanFixPrompt(text: string): string {
  return capText(redactCredentials(text.trim()), FIX_PROMPT_MAX).trim();
}

/** An issue is kept only when both its title and body survive cleaning. */
function readIssue(value: unknown): RetroIssue | null {
  if (!value || typeof value !== "object") return null;
  const { title, body } = value as { title?: unknown; body?: unknown };
  if (typeof title !== "string" || typeof body !== "string") return null;
  const cleanTitle = cleanIssueText(title.replace(/\s+/g, " "), ISSUE_TITLE_MAX);
  const cleanBody = cleanIssueText(body, ISSUE_BODY_MAX);
  if (!cleanTitle || !cleanBody) return null;
  return { title: cleanTitle, body: cleanBody };
}

/** The last fenced JSON block, or the whole answer when the model skipped fences. */
export function readRetroAnswer(text: string): RetroResult | null {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  const candidate = blocks.length > 0 ? blocks.at(-1)?.[1] : text;
  if (!candidate) return null;

  let parsed: { notes?: unknown; evidence?: unknown; fixPrompt?: unknown; issue?: unknown };
  try {
    parsed = JSON.parse(candidate.trim()) as typeof parsed;
  } catch {
    return null;
  }

  if (parsed.notes === null || parsed.notes === undefined) return null;
  if (typeof parsed.notes !== "string") return null;
  const notes = parsed.notes.trim();
  if (!notes || notes.length > 1200) return null;

  const evidence = Array.isArray(parsed.evidence)
    ? parsed.evidence.filter((entry): entry is string => typeof entry === "string")
    : [];
  const result: RetroResult = {
    notes,
    evidence: evidence
      .map((entry) => entry.trim())
      .filter(Boolean)
      .slice(0, 12),
  };

  // Optional fields never reject an answer: a bad one is dropped, the notes stay.
  const fixPrompt = typeof parsed.fixPrompt === "string" ? cleanFixPrompt(parsed.fixPrompt) : "";
  if (fixPrompt) result.fixPrompt = fixPrompt;
  const issue = readIssue(parsed.issue);
  if (issue) result.issue = issue;
  return result;
}

function templateFixPrompt(repo: WasteSignal[]): string {
  return cleanFixPrompt(
    `In this repository's AGENTS.md or CLAUDE.md, add guidance so coding agents avoid: ${repo
      .map((signal) => signal.text)
      .join(
        "; ",
      )}. Prefer the read/search tools over shell readers (cat, grep, find, ls, sed, head, tail, wc, rg) and read a file once unless it changed.`,
  );
}

function templateIssue(details: WasteSignal[], zelio: WasteSignal[]): RetroIssue | null {
  const title = cleanIssueText(
    `Agent run inefficiency: ${zelio[0]?.text ?? ""}`.replace(/\s+/g, " "),
    ISSUE_TITLE_MAX,
  );
  const body = cleanIssueText(
    ["Signals from one agent run:", ...details.map((signal) => `- ${signal.text}`)].join("\n"),
    ISSUE_BODY_MAX,
  );
  return title && body ? { title, body } : null;
}

/**
 * The actions a manager comment offers. The reviewer's fix prompt is kept only
 * when a signal has a repo-instructions cause, and its issue only when a signal
 * has a zelio cause or the guard blocked legitimate work. Missing pieces fall back
 * to templates built from the signals.
 */
export function commentActionsFor(
  result: RetroResult | null,
  details: WasteSignal[],
): CommentActions {
  const repo = details.filter((signal) => signal.cause === "repo-instructions");
  const zelio = details.filter((signal) => signal.cause === "zelio");
  const guarded = details.some((signal) => signal.text.includes("blocked by the guard"));
  const actions: CommentActions = {};

  if (repo.length > 0) {
    const fixPrompt = cleanFixPrompt(result?.fixPrompt ?? "") || templateFixPrompt(repo);
    if (fixPrompt) actions.fixPrompt = fixPrompt;
  }

  if (zelio.length > 0 || guarded) {
    const issue =
      readIssue(result?.issue) ?? (zelio.length > 0 ? templateIssue(details, zelio) : null);
    if (issue) actions.issue = issue;
  }
  return actions;
}

/**
 * The real pass. No tools: the packet is the whole input, so the manager cannot
 * wander into the worktree and re-litigate the work.
 */
export async function reviewRunWithManager(
  input: RetroInput,
  options: { command?: string; timeoutMs?: number } = {},
): Promise<RetroResult | null> {
  const command =
    options.command ??
    input.harness ??
    process.env.ZELIO_RETRO_HARNESS ??
    process.env.ZELIO_HARNESS ??
    "pi";
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  return new Promise<RetroResult | null>((resolve) => {
    const child = spawn(
      command,
      [
        "--mode",
        "rpc",
        "--no-session",
        "--no-mcp",
        "--no-extensions",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-tools",
        "--system-prompt",
        RETRO_PROMPT,
        ...thinkingArgs("low"),
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    let text = "";
    let finished = false;
    const finish = (result: RetroResult | null): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve(result);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    child.stdin.on("error", () => {});
    child.on("error", () => finish(null));
    child.stderr.resume();

    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        let record: { type?: string; assistantMessageEvent?: { type?: string; delta?: string } };
        try {
          record = JSON.parse(line) as typeof record;
        } catch {
          continue;
        }
        if (
          record.type === "message_update" &&
          record.assistantMessageEvent?.type === "text_delta"
        ) {
          text += record.assistantMessageEvent.delta ?? "";
        }
        if (record.type === "agent_settled") child.stdin.end();
      }
    });

    child.on("close", () => finish(readRetroAnswer(text)));
    child.stdin.write(
      JSON.stringify({ id: "retro-1", type: "prompt", message: packet(input) }) + "\n",
    );
  });
}
