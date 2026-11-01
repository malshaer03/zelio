import type { Ticket } from "../db/db.js";

/**
 * The ticket is the whole brief. The agent gets one worktree and one job; the
 * surrounding board, other tickets and the person's conversation are not its
 * business.
 */
export const CODING_AGENT_PROMPT = `You are a coding agent working inside Zelio, a local kanban board for supervising coding agents.

You own exactly one ticket in one git worktree. Implement that ticket and stop. You never merge, never rebase onto the main checkout, and never touch another ticket.

Work from the repository in the current directory. Read the code before changing it, keep the change inside the ticket's scope, and run the checks the acceptance criteria name.

Do not commit, merge, rebase, or push. Leave your changes uncommitted in the worktree so the person can review the diff.`;

export function buildTicketPrompt(ticket: Ticket): string {
  return [
    `Ticket ${ticket.id}: ${ticket.title}`,
    `Goal: ${ticket.goal}`,
    `Out of scope: ${ticket.out_of_scope}`,
    `Acceptance: ${ticket.acceptance}`,
    `Likely files: ${ticket.likely_files.join(", ") || "not predicted"}`,
    "Implement this ticket in the current worktree. When you are done, stop so the person can review the diff.",
  ].join("\n\n");
}
