import { basename } from "node:path";

import type { Ticket } from "../db/db.js";

/** The harnesses whose sessions a person can resume in their own terminal. */
export type HandoffHarness = "claude" | "codex" | "opencode";

export function handoffHarness(command: string | null | undefined): HandoffHarness | null {
  const name = basename(command?.trim() || "");
  return name === "claude" || name === "codex" || name === "opencode" ? name : null;
}

/** POSIX single quoting: safe in zsh and bash for any text, newlines included. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The first message the resumed agent reads. The board's run told it about
 * report_result and board verification; neither applies once the person has
 * the ticket, so this says what does.
 */
export function handoffBrief(
  ticket: Pick<Ticket, "id" | "title" | "goal" | "acceptance">,
  resumed: boolean,
): string {
  const id = ticket.id;
  const lines = resumed
    ? [
        `The person has taken Zelio ticket ${id} into their own terminal. The board stopped its run and will not start another while you have it.`,
      ]
    : [
        `You are working Zelio ticket ${id}: ${ticket.title}`,
        "",
        `Goal: ${ticket.goal}`,
        `Acceptance: ${ticket.acceptance}`,
        "",
        "The person handed this ticket to you from the board; the board will not run its own agent while you have it.",
      ];
  lines.push(
    "",
    "Keep the card current with the zelio CLI (it is on PATH and already authorised for this ticket):",
    `- progress: zelio ticket comment ${id} --type comment --text "..."`,
    `- a question for the person: zelio ticket comment ${id} --type blocker --text "..."`,
    `- finished: zelio ticket comment ${id} --type done --text "<summary>. Verification: <command you ran>"`,
    `  then: zelio ticket status ${id} --to review`,
    "",
    "Ignore earlier instructions about report_result or the board running verify checks; they belonged to the board's run. Wait for the person before acting.",
  );
  return lines.join("\n");
}

export interface HandoffCommandInput {
  harness: HandoffHarness;
  session: string | null;
  worktree: string;
  ticketId: string;
  boardUrl: string;
  token: string;
  agentPath?: string;
  brief: string;
}

/**
 * One line the person pastes into a terminal. It carries the ticket token in
 * the environment because the board's run environment died with its process.
 */
export function handoffCommand(input: HandoffCommandInput): string {
  const env = [
    `ZELIO_TICKET_ID=${shellQuote(input.ticketId)}`,
    `ZELIO_BOARD_URL=${shellQuote(input.boardUrl)}`,
    `ZELIO_TICKET_TOKEN=${shellQuote(input.token)}`,
  ];
  if (input.agentPath) env.push(`PATH=${shellQuote(input.agentPath)}:"$PATH"`);
  const brief = shellQuote(input.brief);
  let agent: string;
  if (input.harness === "opencode") {
    // OpenCode's positional argument is a directory, so the brief is --prompt.
    const session = input.session ? ` --session ${shellQuote(input.session)}` : "";
    agent = `opencode${session} --prompt ${brief}`;
  } else {
    const resume = input.session
      ? input.harness === "claude"
        ? `claude --resume ${shellQuote(input.session)}`
        : `codex resume ${shellQuote(input.session)}`
      : input.harness;
    agent = `${resume} ${brief}`;
  }
  return `cd ${shellQuote(input.worktree)} && ${env.join(" ")} ${agent}`;
}
