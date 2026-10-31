export type State =
  | "proposed"
  | "todo"
  | "queued"
  | "in_progress"
  | "blocked"
  | "review"
  | "done"
  | "cancelled";

export interface Ticket {
  id: string;
  title: string;
  goal: string;
  out_of_scope: string;
  acceptance: string;
  likely_files: string[];
  state: State;
  profile: string | null;
  blocker_kind: "decision" | "needs_human" | null;
  blocker_reason: string | null;
  blocker_unblock: string | null;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
}

export type BoardEvent =
  | { type: "ticket_created"; ticket: Ticket }
  | { type: "ticket_updated"; ticket: Ticket }
  | { type: "comment_added"; comment: { ticket_id: string } };

/**
 * The token arrives in the URL once, then is stripped and kept in
 * sessionStorage. It never sits in the address bar or in a referrer.
 */
export function readToken(): string {
  const url = new URL(window.location.href);
  const fromQuery = url.searchParams.get("t");
  if (fromQuery) {
    window.sessionStorage.setItem("zelio.token", fromQuery);
    url.searchParams.delete("t");
    window.history.replaceState({}, "", url.toString());
    return fromQuery;
  }
  return window.sessionStorage.getItem("zelio.token") ?? "";
}

/**
 * Mirrors the server's spec gate so a draft can name what it's missing instead
 * of just refusing to move. The server still decides — this only explains.
 */
export function checkSpecGaps(ticket: Ticket): string[] {
  const gaps: string[] = [];
  if (!ticket.goal.trim()) gaps.push("a goal");
  if (!ticket.out_of_scope.trim()) gaps.push("out of scope");
  if (!ticket.acceptance.trim()) gaps.push("acceptance criteria");
  if (ticket.likely_files.length === 0) gaps.push("likely files");
  return gaps;
}

export function createApi(token: string) {
  const headers = { "x-zelio-token": token };

  return {
    async tickets(): Promise<Ticket[]> {
      const response = await fetch("/api/tickets", { headers });
      if (!response.ok) throw new Error(`board unavailable (${response.status})`);
      const body = (await response.json()) as { tickets: Ticket[] };
      return body.tickets;
    },

    events(): EventSource {
      return new EventSource(`/api/events?t=${encodeURIComponent(token)}`);
    },
  };
}
