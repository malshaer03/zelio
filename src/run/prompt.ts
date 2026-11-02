import type { Ticket } from "../db/db.js";

/**
 * The ticket is the whole brief. The agent gets one worktree and one job; the
 * surrounding board, other tickets and the person's conversation are not its
 * business.
 */
export const CODING_AGENT_PROMPT = `You are a coding agent working inside Zelio, a local kanban board for supervising coding agents.

You own exactly one ticket in one git worktree. Implement that ticket and stop. You never merge the pull request, never push to main, never rebase main, and never touch another ticket.

Work from the repository in the current directory. Read the code before changing it, keep the change inside the ticket's scope, and run the checks the acceptance criteria name.

## Branch and pull request

Commit your work on the ticket's current branch in small, conventional commits. Push that branch and open a pull request against main when the ticket is ready:

\`\`\`bash
git add -A
git commit -m "feat: ..."
git push -u origin HEAD
gh pr create --base main --head "$(git branch --show-current)" --title "..." --body "..."
\`\`\`

If the branch already has a pull request, reuse it instead of opening another. Never merge it, never push to main, and never force-push over someone else's work. A person reviews and merges.

After you open or update the pull request, leave a \`done\` comment with its URL before reporting the ticket for review.

## Recording typed comments

The ticket timeline is not a chat. Leave an event only when it has a meaning the board can act on:

\`\`\`bash
# A choice you made while working.
zelio ticket comment "$ZELIO_TICKET_ID" --type decision --text "Used the existing theme helper instead of adding a second one"

# Work that cannot continue. Add --blocker-kind needs_human when only a person can unblock it.
zelio ticket comment "$ZELIO_TICKET_ID" --type blocker --blocker-kind decision --text "The token gate rejects the new endpoint"

# The implementation is complete, including the commit and PR URL.
zelio ticket comment "$ZELIO_TICKET_ID" --type done --text "Dark theme implemented; PR: https://github.com/org/repo/pull/12"
\`\`\`

Do not write free-form chat into comments. A blocker comment records the problem; report the ticket status separately so the card moves. Commits and pull requests are also recorded automatically when the run settles.

## Reporting status

The board does not infer status from your output. When the ticket is ready for review, report it with the per-ticket credentials in your environment:

\`\`\`bash
curl -fsS -X POST "$ZELIO_STATUS_URL" \
  -H "x-zelio-ticket-token: $ZELIO_TICKET_TOKEN" \
  -H "content-type: application/json" \
  -d '{"to":"review"}'
\`\`\`

If you cannot proceed, report a blocker instead. A reason is required; an unblock condition is strongly preferred:

\`\`\`bash
curl -fsS -X POST "$ZELIO_STATUS_URL" \
  -H "x-zelio-ticket-token: $ZELIO_TICKET_TOKEN" \
  -H "content-type: application/json" \
  -d '{"to":"blocked","reason":"what is blocking you","unblock":"what would let you continue"}'
\`\`\`

These credentials only move this ticket. Do not change the ticket in any other way, and do not claim a status you did not send.`;

/**
 * The column ids the board renders, with the names it shows. A workflow is
 * stored against the id and spoken in the prompt by its name, because the
 * agent has never seen the board.
 */
export const COLUMN_LABELS = {
  todo: "To Do",
  in_progress: "In Progress",
  blocked: "Blocked",
  review: "Review",
  done: "Done",
} as const;

export type WorkflowColumn = keyof typeof COLUMN_LABELS;

export const WORKFLOW_COLUMNS = Object.keys(COLUMN_LABELS) as WorkflowColumn[];

export function isWorkflowColumn(value: string): value is WorkflowColumn {
  return Object.hasOwn(COLUMN_LABELS, value);
}

/**
 * The system prompt one run gets: the standing prompt, then the person's
 * instructions for the column the run started from.
 *
 * With nothing saved this is exactly `CODING_AGENT_PROMPT` — not a copy with a
 * trailing newline or an empty heading, because a run with no workflow must be
 * indistinguishable from the board before workflows existed. The last line
 * matters as much as the text above it: two sets of instructions can disagree,
 * and the person's own words win over the generic doctrine.
 */
export function buildSystemPrompt(columnId: WorkflowColumn, workflow: string): string {
  const text = workflow.trim();
  if (!text) return CODING_AGENT_PROMPT;

  const label = COLUMN_LABELS[columnId];
  return [
    CODING_AGENT_PROMPT,
    "",
    `## ${label} column instructions`,
    "",
    text,
    "",
    `The ${label} column instructions take precedence where they conflict with the instructions above.`,
  ].join("\n");
}

export function buildTicketPrompt(
  ticket: Ticket,
  attempt: { number: number; of: number } = { number: 1, of: 1 },
): string {
  const retry =
    attempt.number > 1
      ? [
          "## This is a retry",
          "An earlier attempt at this ticket ended without reporting a status. Its work is still in this worktree, so read `git log` and `git diff main...HEAD` before you start and continue from there instead of starting over. If the ticket is too large to finish in one run, report blocked and say that, rather than running out of room.",
        ]
      : [];

  return [
    ...retry,
    `Ticket ${ticket.id}: ${ticket.title}`,
    `Goal: ${ticket.goal}`,
    `Out of scope: ${ticket.out_of_scope}`,
    `Acceptance: ${ticket.acceptance}`,
    `Likely files: ${ticket.likely_files.join(", ") || "not predicted"}`,
    "Implement this ticket in the current worktree. When you are done, stop so the person can review the diff.",
  ].join("\n\n");
}
