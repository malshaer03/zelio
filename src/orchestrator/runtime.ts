import { spawn } from "node:child_process";

import { ORCHESTRATOR_PROMPT } from "./prompt.js";
import type { ChatMessage, DraftCard, Plan } from "./types.js";

/**
 * Runs the orchestrator as a subprocess and returns its plan.
 *
 * Everything here is deliberately boring: one turn, one JSON block, a hard
 * timeout, and a read-only toolset. The agent that plans must never be able to
 * write to the repo — the whole design rests on planning and doing being
 * different agents.
 */

export class OrchestratorError extends Error {
  kind: "harness" | "timeout" | "output";

  constructor(kind: "harness" | "timeout" | "output", message: string) {
    super(message);
    this.name = "OrchestratorError";
    this.kind = kind;
  }
}

export interface RunOptions {
  repoRoot: string;
  messages: ChatMessage[];
  /** The cached repo map, prepended to the prompt. Empty falls back to reading. */
  brief?: string;
  /** Defaults to ZELIO_HARNESS or `pi`. */
  command?: string;
  timeoutMs?: number;
}

// Read-only tools only. `bash`, `edit` and `write` are absent on purpose: a
// planner that can run commands is a planner that can "just fix it".
const TOOLS = "read,grep,find,ls";
const MAX_CARDS = 7;

export function buildPrompt(messages: ChatMessage[], brief = ""): string {
  const last = messages.at(-1);
  const opening = last?.content ?? "";

  const transcript =
    messages.length <= 1
      ? opening
      : `Conversation so far:\n\n${messages
          .map((message) => `${message.role === "user" ? "Person" : "You"}: ${message.content}`)
          .join("\n\n")}\n\nRespond to the last message. Keep every earlier constraint.`;

  if (!brief.trim()) return transcript;
  return `${transcript}\n\n<repo-index>\n${brief}\n</repo-index>\n\nThe index above is the repo as of the last commit. Trust it for paths and manifests; read a file only when the detail matters to a card.`;
}

export async function runOrchestrator(options: RunOptions): Promise<Plan> {
  const command = options.command ?? process.env.ZELIO_HARNESS ?? "pi";
  const timeoutMs = options.timeoutMs ?? 240_000;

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
      TOOLS,
      "--system-prompt",
      ORCHESTRATOR_PROMPT,
    ],
    { cwd: options.repoRoot, stdio: ["pipe", "pipe", "pipe"] },
  );

  let text = "";
  let stderr = "";
  let timedOut = false;

  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });

    // Split on LF only. `readline` also splits on U+2028/U+2029, which are
    // legal inside JSON strings and would corrupt long messages.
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

        // `agent_end` is not the end: retries and compaction can follow.
        if (record.type === "agent_settled") child.stdin.end();
      }
    });

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new OrchestratorError("harness", `${command}: ${error.message}`));
    });

    child.on("exit", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new OrchestratorError("timeout", "the orchestrator timed out"));
      if (code !== 0 && !text.trim()) {
        const tail = stderr.trim().split("\n").slice(-3).join(" ");
        return reject(new OrchestratorError("harness", `${command} exited ${code}: ${tail}`));
      }
      resolve();
    });

    child.stdin.write(
      JSON.stringify({ id: "plan-1", type: "prompt", message: buildPrompt(options.messages) }) +
        "\n",
    );
  });

  await done;

  const plan = parsePlan(text);
  return validatePlan(plan);
}

/**
 * The model is told to end with one fenced json block. Everything before it is
 * prose for the person; everything else is ignored.
 */
export function parsePlan(text: string): Plan {
  const marker = text.lastIndexOf("```json");
  let raw = text.trim();
  if (marker !== -1) {
    const start = marker + 7;
    const close = text.indexOf("```", start);
    raw = text.slice(start, close === -1 ? undefined : close).trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new OrchestratorError("output", "the orchestrator did not return a json block");
  }

  const body = parsed as Partial<Plan>;
  return {
    reply: typeof body.reply === "string" ? body.reply : "",
    questions: Array.isArray(body.questions) ? body.questions.map(String) : [],
    cards: Array.isArray(body.cards) ? body.cards.map(normaliseCard) : [],
  };
}

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function normaliseCard(card: Partial<DraftCard>): DraftCard {
  return {
    title: String(card.title ?? "").trim(),
    goal: String(card.goal ?? "").trim(),
    out_of_scope: String(card.out_of_scope ?? "").trim(),
    acceptance: String(card.acceptance ?? "").trim(),
    likely_files: asStrings(card.likely_files),
    rationale: String(card.rationale ?? "").trim(),
    assumed: asStrings(card.assumed),
  };
}

/** Rejects a plan the board could not act on, rather than storing a broken card. */
export function validatePlan(plan: Plan): Plan {
  if (plan.cards.length > MAX_CARDS) {
    throw new OrchestratorError(
      "output",
      `the plan asked for ${plan.cards.length} cards; the cap is ${MAX_CARDS}`,
    );
  }

  if (plan.questions.length > 0 && plan.cards.length > 0) {
    throw new OrchestratorError("output", "the plan both asked questions and drafted cards");
  }

  for (const card of plan.cards) {
    for (const field of ["title", "goal", "out_of_scope", "acceptance"] as const) {
      if (!card[field]) {
        throw new OrchestratorError("output", `a card is missing ${field}`);
      }
    }
  }

  return plan;
}
