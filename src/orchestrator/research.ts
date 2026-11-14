/**
 * The research step between intake and draft: each question the intake named
 * gets its own read-only scout, and the scouts run side by side while the
 * person answers the planner's questions.
 *
 * Every scout uses the same read-only contract as the repo scout in explore.ts
 * (read, grep, find, ls; no writes, no shell). A scout that fails, times out or
 * is cancelled still yields a finding, so one bad question never hides the rest.
 */
import type { AgentRun, AgentRuntime } from "../run/types.js";
import { SCOUT_MAX_ANSWER_CHARS, SCOUT_PROMPT, SCOUT_TOOL_BUDGET } from "./explore.js";
import type { ResearchFinding, ResearchQuestion } from "./types.js";

export const MAX_RESEARCH = 3;
export const RESEARCH_TIMEOUT_MS = 90_000;
export const RESEARCH_TOOLS = ["read", "grep", "find", "ls"] as const;

/**
 * The nudge sent once a scout crosses `SCOUT_TOOL_BUDGET` tool calls — the same
 * ceiling `scoutRepo` steers at in explore.ts. Without this, a scout that keeps
 * reading past the point of a useful answer runs silently to
 * `RESEARCH_TIMEOUT_MS` and comes back clipped and marked as timed out, instead
 * of answering from what it already has.
 */
export const SCOUT_STEER_MESSAGE =
  "You have read enough to answer. Write your cited answer now and stop.";

const MAX_QUESTION_CHARS = 20_000;
const MAX_PATHS = 6;

/** Deterministic, independent readings of the person's original request. */
export function taskResearchQuestions(description: string): ResearchQuestion[] {
  return [
    `Where does this change belong? Identify relevant entry points, stores and routes. Trace every path that sets or reads the behavior the task describes — UI, API routes, CLI commands, stored rows and config files — and say which one wins when they disagree.`,
    `Which existing tests cover the relevant behavior and entry points?`,
    `How does the closest existing feature implement similar behavior?`,
  ].map((question) => ({
    question: `${question}\n\nTask: ${description.slice(0, MAX_QUESTION_CHARS - 200)}`,
    paths: [],
  }));
}

/** Keeps only well-formed questions, in order, and caps them at MAX_RESEARCH. */
export function normaliseResearch(value: unknown): ResearchQuestion[] {
  if (!Array.isArray(value)) return [];
  const questions: ResearchQuestion[] = [];
  for (const item of value) {
    if (questions.length >= MAX_RESEARCH) break;
    if (!item || typeof item !== "object") continue;
    const record = item as { question?: unknown; paths?: unknown };
    const question = typeof record.question === "string" ? record.question.trim() : "";
    if (question.length === 0 || question.length > MAX_QUESTION_CHARS) continue;
    const paths = Array.isArray(record.paths)
      ? record.paths
          .filter((path): path is string => typeof path === "string")
          .map((path) => path.trim())
          .filter((path) => path.length > 0)
          .slice(0, MAX_PATHS)
      : [];
    const board =
      typeof (record as { board?: unknown }).board === "string"
        ? (record as { board: string }).board.trim()
        : "";
    questions.push({ question, paths, ...(board ? { board } : {}) });
  }
  return questions;
}

export function researchPrompt(question: ResearchQuestion): string {
  const paths = question.paths.filter((path) => path.trim().length > 0);
  return [
    "Question:",
    question.question,
    ...(paths.length > 0 ? ["", "Start here:", ...paths.map((path) => `- ${path}`)] : []),
    "",
    "Answer with findings and cited paths. No card, no code, no plan.",
  ].join("\n");
}

/**
 * The scout for a linked board: it reads that repository, not this one, and
 * answers whether the task needs a change there at all.
 */
export function linkedBoardQuestion(board: string, description: string): ResearchQuestion {
  return {
    board,
    paths: [],
    question: `This repository (${board}) is one the home repository works with. Does this task need a change in it? If so: where it enters, which stores and routes it touches, which tests cover them, and what this repository must accept from or send to the other one. If not, say so.\n\nTask: ${description.slice(0, MAX_QUESTION_CHARS - 600)}`,
  };
}

export interface ResearchOptions {
  runtime: AgentRuntime;
  cwd: string;
  /** Where a scout for a linked board reads; unknown boards read `cwd`. */
  cwdFor?: (board: string) => string | undefined;
  command?: string;
  model?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onFinding?: (finding: ResearchFinding, done: number, total: number) => void;
}

type Outcome = { kind: "ended"; error: string | null } | { kind: "timeout" | "cancelled" };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clip(answer: string): string {
  return answer.length > SCOUT_MAX_ANSWER_CHARS ? answer.slice(0, SCOUT_MAX_ANSWER_CHARS) : answer;
}

function stopRun(run: AgentRun): void {
  try {
    run.abort();
  } catch {
    // A run that is already gone has nothing left to stop.
  }
}

/** Fire-and-forget: a steer that fails must not fail the scout reading it. */
function nudge(run: AgentRun, message: string): void {
  try {
    void run.sendMessage?.(message)?.catch(() => {});
  } catch {
    // The adapter rejected the nudge; the scout still has until its timeout.
  }
}

/** One question, one scout. Never rejects. */
async function scout(
  question: ResearchQuestion,
  options: Required<Pick<ResearchOptions, "runtime" | "cwd" | "timeoutMs">> &
    Pick<ResearchOptions, "command" | "model" | "signal">,
): Promise<ResearchFinding> {
  const started = Date.now();
  const finding = (answer: string, error: string | null): ResearchFinding => ({
    question: question.question,
    answer,
    error,
    durationMs: Date.now() - started,
    ...(question.board ? { board: question.board } : {}),
  });

  if (options.signal?.aborted) return finding("", "cancelled");

  let run: AgentRun;
  try {
    run = options.runtime.spawn(options.cwd, researchPrompt(question), {
      readOnly: true,
      tools: RESEARCH_TOOLS,
      systemPrompt: SCOUT_PROMPT,
      thinking: "low",
      ...(options.command ? { command: options.command } : {}),
      ...(options.model ? { model: options.model } : {}),
    });
  } catch (error) {
    return finding("", messageOf(error));
  }

  let text = "";
  let toolCalls = 0;
  let steered = false;
  const reading: Promise<Outcome> = (async (): Promise<Outcome> => {
    try {
      for await (const event of run.events) {
        if (event.type === "text") text += event.text;
        if (event.type === "tool_start") {
          toolCalls += 1;
          if (!steered && toolCalls >= SCOUT_TOOL_BUDGET) {
            steered = true;
            nudge(run, SCOUT_STEER_MESSAGE);
          }
        }
        if (event.type === "exit") break;
      }
      return { kind: "ended", error: null };
    } catch (error) {
      return { kind: "ended", error: messageOf(error) };
    }
  })();

  let resolveStop: (outcome: Outcome) => void = () => {};
  const stopped = new Promise<Outcome>((resolve) => {
    resolveStop = resolve;
  });
  const timer = setTimeout(() => resolveStop({ kind: "timeout" }), options.timeoutMs);
  const onAbort = () => resolveStop({ kind: "cancelled" });
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const outcome = await Promise.race([reading, stopped]);
    if (outcome.kind === "ended") {
      if (outcome.error !== null) return finding("", outcome.error);
      const answer = text.trim();
      return answer ? finding(clip(answer), null) : finding("", "the scout returned nothing");
    }

    stopRun(run);
    if (outcome.kind === "cancelled") return finding("", "cancelled");

    const seconds = Number((options.timeoutMs / 1000).toFixed(3));
    const partial = clip(text.trim());
    return partial
      ? finding(partial, `timed out after ${seconds}s; answer is partial`)
      : finding("", `timed out after ${seconds}s`);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Runs every question concurrently, in its own read-only scout. Results keep
 * the input order; onFinding fires as each one finishes. Never rejects.
 */
export async function runResearch(
  questions: ResearchQuestion[],
  options: ResearchOptions,
): Promise<ResearchFinding[]> {
  const items = normaliseResearch(questions);
  const total = items.length;
  let done = 0;

  return Promise.all(
    items.map(async (question) => {
      const finding = await scout(question, {
        runtime: options.runtime,
        cwd: (question.board && options.cwdFor?.(question.board)) || options.cwd,
        command: options.command?.trim() || undefined,
        model: options.model?.trim() || undefined,
        timeoutMs: options.timeoutMs ?? RESEARCH_TIMEOUT_MS,
        signal: options.signal,
      });
      done += 1;
      try {
        options.onFinding?.(finding, done, total);
      } catch {
        // A listener must not sink the other scouts.
      }
      return finding;
    }),
  );
}
