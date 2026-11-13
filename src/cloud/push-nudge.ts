import type { BoardEvent, ZelioDb } from "../db/db.js";
import type { State } from "../db/lifecycle.js";

/**
 * Which panel a state renders in. Nine states, five panels: proposed, todo
 * and queued are all To Do, so a card that moves between them has not moved as
 * far as the person is concerned. The client's `columnForState` is the same
 * mapping; `test/push-nudge.test.ts` keeps the two honest.
 */
const PANEL: Record<State, string | null> = {
  proposed: "todo",
  todo: "todo",
  queued: "todo",
  in_progress: "in_progress",
  /** Taken into the person's own agent: still in progress, on the same panel. */
  handed_off: "in_progress",
  blocked: "blocked",
  review: "review",
  done: "done",
  /** Cancelled is not rendered at all, so it is not a move anyone can see. */
  cancelled: null,
};

export function crossesPanel(from: State, to: State): boolean {
  const before = PANEL[from];
  const after = PANEL[to];
  return Boolean(before && after && before !== after);
}

/** How much of a title travels with a nudge. A notification shows one line. */
export const NUDGE_TITLE_CHARS = 60;

/**
 * What a nudge says: which ticket moved and where from and to. The title is
 * the only ticket content that leaves the machine, clipped to one line, so the
 * notification can name the card instead of saying "a card moved". The id is
 * what a tap opens: `#/ticket/<id>` on the board.
 */
export interface PushNudge {
  ticketId: string;
  title: string;
  from: State;
  to: State;
}

/** 61 characters become 60 ending in an ellipsis; 60 are left alone. */
export function nudgeTitle(title: string): string {
  return title.length > NUDGE_TITLE_CHARS ? `${title.slice(0, NUDGE_TITLE_CHARS - 1)}…` : title;
}

/**
 * One background alert per visible move, watched at the database rather than
 * at the handful of routes that happen to move a card. A run that stalls and
 * escalates to Blocked, a merge watcher that completes a ticket, an allocator
 * that starts the next one: all of them land here.
 *
 * Each nudge carries the ticket's title, clipped to one line, and the state it
 * left and the state it entered. Nothing else leaves the machine.
 *
 * The map is seeded from the board so a restart does not replay the cards that
 * were already where they are. A new card is not a move either: the person who
 * created it is looking at the board.
 */
export function watchPushNudges(
  db: Pick<ZelioDb, "listTickets" | "onChange">,
  nudge: (move: PushNudge) => void,
): () => void {
  const states = new Map(db.listTickets().map((ticket) => [ticket.id, ticket.state]));

  return db.onChange((event: BoardEvent) => {
    if (event.type === "comment_added") return;
    if (event.type === "workflow_suggestion") return;
    if (event.type === "repo_changed") return;
    if (event.type === "ticket_deleted") {
      states.delete(event.ticket.id);
      return;
    }

    const from = states.get(event.ticket.id);
    states.set(event.ticket.id, event.ticket.state);
    const to = event.ticket.state;
    if (from === undefined || from === to) return;
    if (crossesPanel(from, to)) {
      nudge({ ticketId: event.ticket.id, title: nudgeTitle(event.ticket.title), from, to });
    }
  });
}
