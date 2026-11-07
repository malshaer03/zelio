import { spawn } from "node:child_process";

import type { AgentAction } from "./types.js";
import { thinkingArgs } from "./thinking.js";
import type { StageWorkflow } from "./workflow.js";

/**
 * A manager reads one finished run and proposes a better standing instruction.
 *
 * The developer cannot be the judge of its own run: it will explain the loop it
 * ran as diligence. So this is a separate, read-only pass over the evidence the
 * run actually left — commands, durations, failures — and its only output is a
 * proposal. A person applies it or refuses it; nothing here touches a workflow.
 */

/**
 * Enough evidence to suggest one edit; below this, silence is cheaper than a
 * guess.
 *
 * `toolCalls` is the run's total, not the trace's length: the trace is capped
 * at twelve rows, so a run of thirty calls would otherwise never be named.
 */
export function wasteSignals(
  actions: AgentAction[],
  durationMs = 0,
  toolCalls = actions.length,
): string[] {
  const signals: string[] = [];
  const failed = actions.filter((action) => action.state === "failed");
  if (failed.length >= 2) signals.push(`${failed.length} commands failed`);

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
    if (entry.count >= 3) signals.push(`ran "${entry.detail}" ${entry.count} times`);
  }

  const formatChecks = actions.filter(
    (action) => /oxfmt|prettier|fmt:check/.test(action.detail) && action.state === "failed",
  );
  if (formatChecks.length >= 2) signals.push(`format check failed ${formatChecks.length} times`);

  if (toolCalls >= 20) signals.push(`${toolCalls} tool calls in one run`);
  if (durationMs >= 120_000) signals.push(`run took ${Math.round(durationMs / 1000)}s`);

  return [...new Set(signals)].slice(0, 8);
}

export interface RetroInput {
  ticketId: string;
  state: string;
  attempt: number;
  durationMs: number;
  actions: AgentAction[];
  workflow: StageWorkflow;
  /** Deterministic reasons this run is worth a look; never empty in practice. */
  signals: string[];
}

export interface RetroResult {
  /** The complete replacement text for the stage's notes. */
  notes: string;
  evidence: string[];
}

/** Injected by the server; tests and the default both use this shape. */
export type RetroReviewer = (input: RetroInput) => Promise<RetroResult | null>;

const RETRO_PROMPT = `You review one finished developer run for Zelio. Your only output is a proposal to improve the standing "How I work" notes for the In Progress stage.

Rules:
- Use only the evidence below. Do not invent commands, files or failures.
- Propose a change only when the evidence shows wasted time, a repeated correction, or a check that is done in several steps when one command would do.
- Return the complete replacement notes, not a diff. Keep every existing instruction that is still true; change the minimum that fixes the waste.
- Never weaken verification: do not remove a test, skip a check, or tell an agent to trust an unverified result. If the only honest advice is "do less checking", return null.
- A command you recommend must already exist in the repo; the evidence shows the scripts it ran.
- Stay under 900 characters. Imperative, concrete, no preamble.

Return exactly one JSON object and nothing else:
{"notes": "the full replacement notes", "evidence": ["the exact command or timing this came from"]}
or {"notes": null, "evidence": []} when there is nothing worth changing.`;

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
    ...input.signals.map((signal) => `- ${signal}`),
    "",
    "Current notes:",
    input.workflow.notes.trim() || "(empty)",
    "",
    "Checks that count as done:",
    ...(input.workflow.checks.length > 0
      ? input.workflow.checks.map((check) => `- ${check.label}: ${check.command}`)
      : ["- none configured"]),
    "",
    "Commands this run executed, in order:",
    commands || "(no commands)",
  ].join("\n");
}

/** The last fenced JSON block, or the whole answer when the model skipped fences. */
export function readRetroAnswer(text: string): RetroResult | null {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  const candidate = blocks.length > 0 ? blocks.at(-1)?.[1] : text;
  if (!candidate) return null;

  let parsed: { notes?: unknown; evidence?: unknown };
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
  return {
    notes,
    evidence: evidence
      .map((entry) => entry.trim())
      .filter(Boolean)
      .slice(0, 12),
  };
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
    options.command ?? process.env.ZELIO_RETRO_HARNESS ?? process.env.ZELIO_HARNESS ?? "pi";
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
