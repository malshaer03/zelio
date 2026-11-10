import { readFileSync } from "node:fs";
import { normaliseRunResult } from "./result.js";

export const RESULT_TOOL_EXTENSION = new URL("./result-tool.js", import.meta.url);

export async function submitRunResult(
  value: unknown,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<{ accepted: true; state: "review" | "blocked" }> {
  const parsed = normaliseRunResult(value);
  if (!parsed.ok) throw new Error(parsed.error);
  const token = env.ZELIO_TICKET_TOKEN;
  const ticket = env.ZELIO_TICKET_ID;
  const board = env.ZELIO_BOARD_URL?.replace(/\/$/, "");
  if (!token || !ticket || !board)
    throw new Error("report_result is available only inside an active Zelio ticket run");
  const response = await fetch(`${board}/api/tickets/${encodeURIComponent(ticket)}/report`, {
    method: "POST",
    headers: { "x-zelio-ticket-token": token, "content-type": "application/json" },
    body: JSON.stringify(parsed.report),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
    accepted?: boolean;
    state?: string;
  };
  if (!response.ok || body.accepted !== true || !["review", "blocked"].includes(body.state ?? "")) {
    throw new Error(
      body.error ??
        `result was not accepted (${response.status}); inspect the response and continue the ticket`,
    );
  }
  return { accepted: true, state: body.state as "review" | "blocked" };
}

/** CLI fallback for adapters without native extension tools. */
export async function reportResultFile(path: string, env: NodeJS.ProcessEnv): Promise<void> {
  const report: unknown = JSON.parse(readFileSync(path, "utf8"));
  const receipt = await submitRunResult(report, env);
  console.log(`Result accepted: ticket moved to ${receipt.state}.`);
}

const string = { type: "string", minLength: 1, maxLength: 2_000 };
export const RESULT_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["ready_for_review", "blocked"] },
    summary: string,
    required_evidence: {
      type: "array",
      maxItems: 16,
      items: {
        type: "object",
        properties: {
          requirement: { ...string, maxLength: 1_000 },
          result: { type: "string", enum: ["met", "failed", "unverified"] },
          evidence: string,
          command: { ...string, maxLength: 3_000 },
          limitations: string,
        },
        required: ["requirement", "result", "evidence"],
        additionalProperties: false,
      },
    },
    remaining_assurance: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        properties: {
          requirement: { ...string, maxLength: 1_000 },
          owner: { ...string, maxLength: 200 },
          next_step: string,
        },
        required: ["requirement", "owner", "next_step"],
        additionalProperties: false,
      },
    },
    reason: string,
    unblock: string,
  },
  required: ["outcome", "summary"],
  additionalProperties: false,
};

interface ResultToolApi {
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: typeof RESULT_TOOL_PARAMETERS;
    executionMode: "sequential";
    execute: (
      id: string,
      args: unknown,
      signal?: AbortSignal,
    ) => Promise<{
      content: { type: "text"; text: string }[];
      details: unknown;
      terminate: boolean;
    }>;
  }): void;
}

export default function registerResultTool(pi: ResultToolApi): void {
  pi.registerTool({
    name: "report_result",
    label: "Report ticket result",
    executionMode: "sequential",
    description:
      "Declare this ticket ready for human review or genuinely blocked. Zelio validates observed command evidence, records the human-readable report, and moves only this ticket. List every required acceptance at its agreed verification standard, with evidence and limitations. remaining_assurance is only for previously agreed later review/deployment gates, never for deferring required acceptance. Passing checks are not a security guarantee or deployment approval. A rejected report leaves the ticket running: correct the issue and continue.",
    parameters: RESULT_TOOL_PARAMETERS,
    async execute(_id, args, signal) {
      const receipt = await submitRunResult(args, process.env, signal);
      return {
        content: [{ type: "text", text: JSON.stringify(receipt) }],
        details: receipt,
        terminate: true,
      };
    },
  });
}
