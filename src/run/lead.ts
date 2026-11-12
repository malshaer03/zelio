import { normaliseVerify } from "../db/db.js";
import type { VerifyCheck } from "./finish.js";
import type { AgentRun, AgentRuntime } from "./types.js";

/**
 * The lead is a stronger model consulted before a person is bothered. It reads
 * the stuck ticket and the worktree, then returns one decision. It is read-only
 * by construction: the tool list is the allow-list, and nothing it returns is
 * applied here; the run manager decides what to do with it.
 */

export type LeadTrigger = "checks_failing" | "developer_blocked" | "no_status";

export interface LeadInput {
  ticketId: string;
  title: string;
  goal: string;
  outOfScope: string;
  acceptance: string;
  /** The files the planner expected the work to touch. */
  likelyFiles: string[];
  /**
   * What the planner verified while writing the card, including the person's
   * intent and the planner's decisions and assumptions. It is the only channel
   * the planner's understanding has into a consult.
   */
  context: string[];
  verify: VerifyCheck[];
  trigger: LeadTrigger;
  /** Why the lead was called: the failing check, or the developer's blocker reason. */
  reason: string;
  /** Failure output or the developer's unblock text; may be empty. */
  failure: string;
  /** The ticket's diff so far, already truncated by the caller. */
  diff: string;
  /** The developer's last commands, e.g. "[FAILED] pnpm test test/a.test.ts". */
  actions: string[];
  /** 1-based: which consult on this ticket this is. */
  consult: number;
  /**
   * The lead's own earlier answers on this ticket, oldest first. Each consult is
   * a fresh session, so this is what lets the second one build on the first
   * instead of repeating it.
   */
  earlier: string[];
  worktreePath: string;
}

export type LeadDecision =
  | { decision: "guide"; guidance: string }
  | { decision: "revise"; guidance: string; verify?: VerifyCheck[]; acceptance?: string }
  | { decision: "ask"; question: string; options: string[] };

export type LeadConsultant = (input: LeadInput) => Promise<LeadDecision | null>;

export const LEAD_TOOLS = ["read", "grep", "find", "ls"] as const;

const LEAD_TIMEOUT_MS = 180_000;

/** Characters kept from each earlier answer; a revise carries its verify list too. */
const EARLIER_MAX = 3000;

export const LEAD_PROMPT = `You are the lead engineer on a Zelio board. A cheaper developer model works each ticket; you are called only when it is stuck. You are read-only: you can read and search the worktree, and you never edit files, run commands, commit, or move tickets.

You get the ticket (goal, out of scope, acceptance, likely files, verify commands), what the planner verified while writing it, why you were called, the failure output, the diff so far, and the developer's last commands. The planner's facts and the person's intent there are why the ticket exists: weigh the developer's work against them. If you answered on this ticket before, your earlier answers are included and the developer is stuck again after following them: do not repeat them, say what they missed, or revise the ticket if it is the ticket that is wrong. Read the code you need to be sure, then decide one thing:

- "guide": the ticket is right and the developer can finish it. Write what a capable but literal junior needs to finish: the cause of the failure, the files and functions to change, and the approach. Concrete, under 1200 characters. This is the usual answer.
- "revise": the ticket itself is wrong. A verify command names a file or script that does not exist or contradicts the acceptance, or the acceptance contradicts itself or the repository. Give the corrected verify list and/or acceptance, plus guidance. Never remove or weaken a check because the code fails it; only fix a check that is itself wrong.
- "ask": only when a person must decide something the ticket and the repository do not settle: a product choice, a missing credential or external resource, or a conflict with an explicit constraint. Ask one question with two to four concrete options.

Remaining work, size, difficulty and failing tests are never reasons to ask; guide instead.

Answer with exactly one fenced json block and nothing after it, one of:
{"decision":"guide","guidance":"..."}
{"decision":"revise","guidance":"...","verify":[{"label":"...","command":"..."}],"acceptance":"..."}
{"decision":"ask","question":"...","options":["...","..."]}
In "revise", verify and acceptance are each optional, but at least one must be present.`;

const TRIGGER_WORDS: Record<LeadTrigger, string> = {
  checks_failing: "the board's checks still fail",
  developer_blocked: "the developer reported a blocker",
  no_status: "the developer stopped without finishing",
};

/** A fence longer than any backtick run in the diff, so the diff cannot close it early. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** A bulleted list, or "(none)" so an empty section still reads as checked. */
function listed(lines: string[]): string[] {
  return lines.length > 0 ? lines.map((line) => `- ${line}`) : ["(none)"];
}

export function leadPacket(input: LeadInput): string {
  const verify =
    input.verify.length > 0
      ? input.verify.map((check) => `- ${check.label}: ${check.command}`)
      : ["- none"];
  const actions =
    input.actions.length > 0
      ? input.actions.map((action, index) => `${index + 1}. ${action}`)
      : ["(none)"];
  const diffText = input.diff.replace(/\s+$/, "");
  const diff = diffText.trim()
    ? (() => {
        const fence = fenceFor(diffText);
        return [`${fence}diff`, diffText, fence];
      })()
    : ["(no changes)"];
  const earlier =
    input.earlier.length > 0
      ? [
          "",
          "Your earlier answers on this ticket (the developer followed them and is stuck again):",
          ...input.earlier.flatMap((answer, index) => [
            `${index + 1}.`,
            answer.length > EARLIER_MAX ? `${answer.slice(0, EARLIER_MAX)}…` : answer,
          ]),
        ]
      : [];

  return [
    `Ticket ${input.ticketId}: ${input.title}`,
    `Why you were called: ${TRIGGER_WORDS[input.trigger]} — ${input.reason}`,
    `This is consult ${input.consult} on this ticket.`,
    ...earlier,
    "",
    "Goal:",
    input.goal,
    "",
    "Out of scope:",
    input.outOfScope,
    "",
    "Acceptance:",
    input.acceptance,
    "",
    "Likely files:",
    ...listed(input.likelyFiles),
    "",
    "What the planner verified:",
    ...listed(input.context),
    "",
    "Verify commands:",
    ...verify,
    "",
    "Failure output:",
    input.failure.trim() ? input.failure : "(none)",
    "",
    "Developer's last commands:",
    ...actions,
    "",
    "Diff so far:",
    ...diff,
  ].join("\n");
}

/** A trimmed string of bounded length, or null. */
function boundedText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= min && trimmed.length <= max ? trimmed : null;
}

/** The last fenced block, or the whole answer when the model skipped fences. */
export function readLeadDecision(text: string): LeadDecision | null {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  const candidate = blocks.length > 0 ? blocks.at(-1)?.[1] : text;
  if (!candidate) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate.trim());
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;

  switch (record.decision) {
    case "guide": {
      const guidance = boundedText(record.guidance, 1, 2000);
      return guidance === null ? null : { decision: "guide", guidance };
    }
    case "revise": {
      const guidance = boundedText(record.guidance, 1, 2000);
      if (guidance === null) return null;

      let verify: VerifyCheck[] | undefined;
      if (record.verify !== undefined) {
        const checks = normaliseVerify(record.verify);
        if (checks.length === 0) return null;
        verify = checks;
      }

      let acceptance: string | undefined;
      if (record.acceptance !== undefined) {
        const note = boundedText(record.acceptance, 1, 3000);
        if (note === null) return null;
        acceptance = note;
      }

      if (verify === undefined && acceptance === undefined) return null;
      return {
        decision: "revise",
        guidance,
        ...(verify ? { verify } : {}),
        ...(acceptance ? { acceptance } : {}),
      };
    }
    case "ask": {
      const question = boundedText(record.question, 1, 500);
      if (question === null || !Array.isArray(record.options)) return null;
      if (record.options.length < 2 || record.options.length > 4) return null;
      const options: string[] = [];
      for (const option of record.options) {
        const choice = boundedText(option, 1, 200);
        if (choice === null) return null;
        options.push(choice);
      }
      return { decision: "ask", question, options };
    }
    default:
      return null;
  }
}

/**
 * One read-only consult. Never throws: a timeout aborts the run, and a spawn
 * failure or a broken stream resolves null, which the caller treats as no answer.
 */
export async function consultLead(
  input: LeadInput,
  options: { runtime: AgentRuntime; command?: string; model?: string; timeoutMs?: number },
): Promise<LeadDecision | null> {
  const timeoutMs = options.timeoutMs ?? LEAD_TIMEOUT_MS;
  const command = options.command?.trim();
  const model = options.model?.trim();

  let run: AgentRun;
  try {
    run = options.runtime.spawn(input.worktreePath, leadPacket(input), {
      readOnly: true,
      tools: LEAD_TOOLS,
      systemPrompt: LEAD_PROMPT,
      thinking: "high",
      ...(command ? { command } : {}),
      ...(model ? { model } : {}),
    });
  } catch {
    return null;
  }

  let text = "";
  const reading = (async (): Promise<"done" | "failed"> => {
    try {
      for await (const event of run.events) {
        if (event.type === "text") text += event.text;
        if (event.type === "exit") break;
      }
      return "done";
    } catch {
      return "failed";
    }
  })();

  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });

  try {
    const outcome = await Promise.race([reading, timedOut]);
    if (outcome !== "done") {
      run.abort();
      return null;
    }
    return readLeadDecision(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
