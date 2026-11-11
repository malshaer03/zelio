/**
 * A read-only scout the planner can send into the repo.
 *
 * The planner's own turn is bounded, and its context is the card it has to
 * write. A question like "where does a ticket transition write status, and what
 * test covers it" needs six to ten reads that should not land in the planner's
 * transcript one result at a time. This spawns a second pi with only
 * read/grep/find/ls, gets a cited answer back, and keeps the planner's context
 * for synthesis.
 *
 * The scout cannot write, cannot run a shell, and has no extension: it is the
 * same read-only contract as the planner, one level down. Its output is treated
 * as untrusted prose like a fetched page; the planner still has to cite it.
 */
import { spawn } from "node:child_process";

import { thinkingArgs } from "../run/thinking.js";

/** Enough to trace a path and its test; small enough that the wait stays bounded. */
export const SCOUT_TOOL_BUDGET = 12;

/** The outer planning turn is 240s; a scout that eats half of it is too slow. */
export const SCOUT_TIMEOUT_MS = 90_000;

/** More than this is a document, not an answer to one question. */
export const SCOUT_MAX_ANSWER_CHARS = 8_000;

export const SCOUT_PROMPT = `You are a read-only repository scout for Zelio's planner. You answer one question about this repo with evidence, then stop.

Rules:
- Read the repo. You cannot write, run a shell, or change anything.
- Find the entry point, the store, and the test that would judge it. Cite every claim as path:line.
- Answer in at most 300 words: the answer first, then an "Evidence:" list, one path:line per line with why it matters.
- If you cannot find it, say what you searched and where you looked. Never guess, never propose a card, never write code.`;

export interface ScoutOptions {
  question: string;
  /** Files or directories the planner already suspects; a starting point, not a fence. */
  paths?: string[];
  cwd?: string;
  command?: string;
  timeoutMs?: number;
  maxToolCalls?: number;
  signal?: AbortSignal;
}

interface ScoutRecord {
  type?: string;
  assistantMessageEvent?: { type?: string; delta?: string };
  toolName?: string;
}

/**
 * One question in, one cited answer out.
 *
 * The scout is steered at its tool limit and stopped a few calls later, the
 * same protocol the planner uses: a ceiling that only exists in the prompt is a
 * request, and a scout that ignores it must not become an unbounded process.
 */
export async function scoutRepo(options: ScoutOptions): Promise<string> {
  const question = options.question.trim();
  if (!question) throw new Error("explore needs a question to answer");
  if (options.signal?.aborted) throw new Error("explore was cancelled");

  const paths = (options.paths ?? [])
    .filter((path): path is string => typeof path === "string" && path.trim().length > 0)
    .map((path) => path.trim())
    .slice(0, 12);
  const command = options.command ?? process.env.ZELIO_HARNESS ?? "pi";
  const timeoutMs = options.timeoutMs ?? SCOUT_TIMEOUT_MS;
  const maxToolCalls = options.maxToolCalls ?? SCOUT_TOOL_BUDGET;

  const prompt = [
    "Question:",
    question,
    ...(paths.length > 0 ? ["", "Start here:", ...paths.map((path) => `- ${path}`)] : []),
    "",
    "Answer with findings and cited paths. No card, no code, no plan.",
  ].join("\n");

  return new Promise<string>((resolve, reject) => {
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
        "--tools",
        "read,grep,find,ls",
        "--system-prompt",
        SCOUT_PROMPT,
        ...thinkingArgs("low"),
      ],
      { cwd: options.cwd ?? process.cwd(), stdio: ["pipe", "pipe", "pipe"] },
    );

    let text = "";
    let stderr = "";
    let calls = 0;
    let steered = false;
    let stopped = false;
    let timedOut = false;
    let finished = false;

    const finish = (settle: () => void): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      settle();
    };

    const send = (record: Record<string, unknown>): void => {
      if (child.killed) return;
      try {
        child.stdin.write(`${JSON.stringify(record)}\n`);
      } catch {
        // `close`/`error` already decides the outcome.
      }
    };

    const abort = (): void => {
      finish(() => reject(new Error("explore was cancelled")));
      child.kill("SIGKILL");
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    options.signal?.addEventListener("abort", abort, { once: true });

    child.stdin.on("error", () => {});
    child.on("error", (error) => {
      finish(() => reject(new Error(`${command}: ${error.message}`)));
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-2000);
    });

    // Split on LF only, like the planner's parser: U+2028 inside JSON is legal
    // and `readline` would cut a message in half.
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;

        let record: ScoutRecord;
        try {
          record = JSON.parse(line) as ScoutRecord;
        } catch {
          continue;
        }

        if (
          record.type === "message_update" &&
          record.assistantMessageEvent?.type === "text_delta"
        ) {
          text += record.assistantMessageEvent.delta ?? "";
        }

        if (record.type === "tool_execution_start") {
          calls += 1;
          if (calls >= maxToolCalls && !steered) {
            steered = true;
            send({
              id: "scout-budget",
              type: "steer",
              message: `You have used ${calls} tool calls. Answer now from what you read, with cited paths.`,
            });
          } else if (calls > maxToolCalls + 3 && !stopped) {
            stopped = true;
            send({ id: "scout-stop", type: "abort" });
          }
        }

        // No wrap-up turn: the scout is research, not the card. When it
        // settles, whatever it wrote is the answer.
        if (record.type === "agent_settled") child.stdin.end();
      }
    });

    child.on("close", (code) => {
      const answer = text.trim();
      if (timedOut) {
        return finish(() => reject(new Error(`explore timed out after ${timeoutMs}ms`)));
      }
      if (!answer) {
        const tail = stderr.trim().slice(-500);
        return finish(() =>
          reject(new Error(`${command} exited ${code}: ${tail || "the scout wrote no answer"}`)),
        );
      }
      const clipped =
        answer.length > SCOUT_MAX_ANSWER_CHARS
          ? `${answer.slice(0, SCOUT_MAX_ANSWER_CHARS)}\n… (${answer.length - SCOUT_MAX_ANSWER_CHARS} more characters)`
          : answer;
      finish(() => resolve(clipped));
    });

    send({ id: "explore-1", type: "prompt", message: prompt });
  });
}
