/**
 * The agent's CLI inside a ticket worktree. It talks to the board over HTTP
 * with the per-run token in the environment; it never opens the database and
 * cannot comment on another ticket.
 */

import { reportResultFile } from "./run/result-tool.js";

type BlockerKind = "decision" | "needs_human";

const USAGE = `Usage:
  zelio ticket comment <ticket-id> --type <comment|decision|blocker|done|review> --text "..."
  zelio ticket report <ticket-id> --file <result.json>
  zelio ticket status <ticket-id> --to <review|blocked> [--reason "..."]

Options:
  --blocker-kind <decision|needs_human>  required for blocker comments; defaults to decision
  --reply-to <comment-id>                 link a reply to the comment it answers`;

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function boardUrl(env: NodeJS.ProcessEnv): string | undefined {
  if (env.ZELIO_BOARD_URL) return env.ZELIO_BOARD_URL.replace(/\/$/, "");
  if (env.ZELIO_STATUS_URL) {
    try {
      return new URL(env.ZELIO_STATUS_URL).origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function ticketCommand(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const [subcommand, ticketId, ...rest] = argv;
  if (subcommand === "report" && ticketId) {
    const file = option(rest, "--file");
    if (!file) {
      console.error("--file must name a JSON result report");
      return 1;
    }
    if (env.ZELIO_TICKET_ID !== ticketId) {
      console.error("this report must belong to the active ticket run");
      return 1;
    }
    try {
      await reportResultFile(file, env);
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "result report failed");
      return 1;
    }
  }
  if (subcommand === "status" && ticketId) return statusCommand(ticketId, rest, env);
  if (subcommand !== "comment" || !ticketId) {
    console.error(USAGE);
    return 1;
  }

  const type = option(rest, "--type");
  const text = option(rest, "--text");
  const requestedKind = option(rest, "--blocker-kind");
  const replyTo = option(rest, "--reply-to");

  if (
    type !== "comment" &&
    type !== "decision" &&
    type !== "blocker" &&
    type !== "done" &&
    type !== "review"
  ) {
    console.error("--type must be comment, decision, blocker, done or review");
    return 1;
  }
  if (!text?.trim()) {
    console.error("--text is required");
    return 1;
  }
  if (type !== "blocker" && requestedKind !== undefined) {
    console.error("--blocker-kind only applies to --type blocker");
    return 1;
  }
  if (
    requestedKind !== undefined &&
    requestedKind !== "decision" &&
    requestedKind !== "needs_human"
  ) {
    console.error("--blocker-kind must be decision or needs_human");
    return 1;
  }

  const token = env.ZELIO_TICKET_TOKEN;
  const board = boardUrl(env);
  const ownTicket = env.ZELIO_TICKET_ID;
  if (!token || !board) {
    console.error(
      "not inside a Zelio ticket run: ZELIO_TICKET_TOKEN and ZELIO_BOARD_URL are missing",
    );
    return 1;
  }
  if (ownTicket && ownTicket !== ticketId) {
    console.error(`this run belongs to ${ownTicket}, not ${ticketId}`);
    return 1;
  }

  const response = await fetch(
    `${board}/api/tickets/${encodeURIComponent(ticketId)}/agent-comments`,
    {
      method: "POST",
      headers: {
        "x-zelio-ticket-token": token,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        type,
        text: text.trim(),
        ...(replyTo ? { reply_to: replyTo } : {}),
        ...(type === "blocker"
          ? { blocker_kind: (requestedKind as BlockerKind | undefined) ?? "decision" }
          : {}),
      }),
    },
  );

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    console.error(body.error ?? `comment failed (${response.status})`);
    return 1;
  }

  console.log(`Recorded ${type} comment on ${ticketId}.`);
  return 0;
}

/**
 * Moves the agent's own ticket to Review or Blocked. A board run normally ends
 * its turn instead; this is for the agent a person took the ticket into.
 */
async function statusCommand(
  ticketId: string,
  rest: string[],
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const to = option(rest, "--to");
  const reason = option(rest, "--reason")?.trim();
  if (to !== "review" && to !== "blocked") {
    console.error("--to must be review or blocked");
    return 1;
  }
  if (to === "blocked" && !reason) {
    console.error("--reason is required for blocked");
    return 1;
  }
  const token = env.ZELIO_TICKET_TOKEN;
  const board = boardUrl(env);
  if (!token || !board) {
    console.error("not inside a Zelio ticket: ZELIO_TICKET_TOKEN and ZELIO_BOARD_URL are missing");
    return 1;
  }
  if (env.ZELIO_TICKET_ID && env.ZELIO_TICKET_ID !== ticketId) {
    console.error(`this token belongs to ${env.ZELIO_TICKET_ID}, not ${ticketId}`);
    return 1;
  }
  const response = await fetch(`${board}/api/tickets/${encodeURIComponent(ticketId)}/status`, {
    method: "POST",
    headers: { "x-zelio-ticket-token": token, "content-type": "application/json" },
    body: JSON.stringify({ to, ...(reason ? { reason } : {}) }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    console.error(body.error ?? `status failed (${response.status})`);
    return 1;
  }
  console.log(`Moved ${ticketId} to ${to}.`);
  return 0;
}
