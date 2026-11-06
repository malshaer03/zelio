import type { BoardEvent, ZelioDb } from "../db/db.js";
import type { State } from "../db/lifecycle.js";

/**
 * Which panel a state renders in. Eight states, five panels: proposed, todo
 * and queued are all To Do, so a card that moves between them has not moved as
 * far as the person is concerned. The client's `columnForState` is the same
 * mapping; `test/push-nudge.test.ts` keeps the two honest.
 */
const PANEL: Record<State, string | null> = {
  proposed: "todo",
  todo: "todo",
  queued: "todo",
  in_progress: "in_progress",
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

/**
 * One background alert per visible move, watched at the database rather than
 * at the handful of routes that happen to move a card. A run that stalls and
 * escalates to Blocked, a merge watcher that completes a ticket, an allocator
 * that starts the next one: all of them land here.
 *
 * The map is seeded from the board so a restart does not replay the cards that
 * were already where they are. A new card is not a move either: the person who
 * created it is looking at the board.
 */
export function watchPushNudges(
  db: Pick<ZelioDb, "listTickets" | "onChange">,
  nudge: () => void,
): () => void {
  const states = new Map(db.listTickets().map((ticket) => [ticket.id, ticket.state]));

  return db.onChange((event: BoardEvent) => {
    if (event.type === "comment_added") return;
    if (event.type === "workflow_suggestion") return;
    if (event.type === "ticket_deleted") {
      states.delete(event.ticket.id);
      return;
    }

    const from = states.get(event.ticket.id);
    states.set(event.ticket.id, event.ticket.state);
    if (from === undefined || from === event.ticket.state) return;
    if (crossesPanel(from, event.ticket.state)) nudge();
  });
}
