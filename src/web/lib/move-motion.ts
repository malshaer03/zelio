import { columnForState, type ColumnConfig } from "../components/columns";
import type { Ticket } from "./api";

/** How long a card takes to shrink out of its old column. */
export const MOVE_OUT_MS = 160;
/** How long a card takes to grow into its new column, once the shrink is done. */
export const MOVE_IN_MS = 200;

export type ColumnId = ColumnConfig["id"];

/**
 * One ticket caught between two columns. While `out` is playing the card is
 * rendered only as a ghost in its old column, so it can shrink where it stood.
 * When the shrink ends the phase flips to `in` and the live card grows in the
 * new column.
 */
export interface BoardMove {
  id: number;
  /** The card as it looked in the old column; the ghost renders this. */
  ticket: Ticket;
  from: ColumnId;
  /** Position within the old column, so the ghost doesn't jump to the end. */
  fromIndex: number;
  to: ColumnId;
  phase: "out" | "in";
}

export interface BoardState {
  tickets: Ticket[];
  moves: BoardMove[];
  nextMoveId: number;
}

export type BoardAction =
  | { type: "loaded"; tickets: Ticket[] }
  | { type: "sync"; tickets: Ticket[]; animate?: boolean }
  | { type: "upsert"; ticket: Ticket; animate?: boolean }
  | { type: "forget"; ticketId: string }
  | { type: "out-finished"; id: number }
  | { type: "in-finished"; id: number };

export const EMPTY_BOARD: BoardState = { tickets: [], moves: [], nextMoveId: 1 };

/**
 * How many cards of `columnId` come before `index`. A ticket already shrinking
 * out of that column still occupies its slot on screen, so it counts too.
 */
function columnIndex(
  tickets: Ticket[],
  moves: BoardMove[],
  index: number,
  columnId: ColumnId,
): number {
  let count = 0;
  for (let i = 0; i < index; i += 1) {
    const ticket = tickets[i];
    if (!ticket) continue;
    const live = columnForState(ticket.state)?.id === columnId;
    const ghost = moves.some(
      (move) => move.phase === "out" && move.from === columnId && move.ticket.id === ticket.id,
    );
    if (live || ghost) count += 1;
  }
  return count;
}

function upsertTicket(state: BoardState, ticket: Ticket, animate: boolean): BoardState {
  const index = state.tickets.findIndex((current) => current.id === ticket.id);
  const previous = index === -1 ? undefined : state.tickets[index];
  // A card the board has never seen has nothing to animate from.
  if (!previous) return { ...state, tickets: [...state.tickets, ticket] };

  const tickets = state.tickets.slice();
  tickets[index] = ticket;

  const to = columnForState(ticket.state);
  const existing = state.moves.find((move) => move.ticket.id === ticket.id);

  /*
   * A ticket already between columns keeps its animation; it just lands in
   * whatever column the newest event names. Reusing the move (and its id) is
   * what lets the timers and the CSS animation finish together.
   */
  if (existing) {
    if (!to || existing.to === to.id) return { ...state, tickets };
    if (existing.phase === "out") {
      return {
        ...state,
        tickets,
        moves: state.moves.map((move) => (move.id === existing.id ? { ...move, to: to.id } : move)),
      };
    }
    // It was already growing in the previous column: shrink it back out of
    // that one instead of letting it teleport.
    return {
      ...state,
      tickets,
      moves: state.moves.map((move) =>
        move.id === existing.id
          ? {
              ...move,
              ticket: previous,
              from: existing.to,
              fromIndex: columnIndex(state.tickets, state.moves, index, existing.to),
              to: to.id,
              phase: "out" as const,
            }
          : move,
      ),
    };
  }

  const from = columnForState(previous.state);
  if (!animate || !from || !to || from.id === to.id) return { ...state, tickets };

  return {
    ...state,
    tickets,
    moves: [
      ...state.moves,
      {
        id: state.nextMoveId,
        ticket: previous,
        from: from.id,
        fromIndex: columnIndex(state.tickets, state.moves, index, from.id),
        to: to.id,
        phase: "out",
      },
    ],
    nextMoveId: state.nextMoveId + 1,
  };
}

/**
 * The board's tickets plus the moves still playing. Every change to a ticket
 * funnels through here so a card never appears in its new column before the
 * shrink in the old one is finished.
 */
export function boardReducer(state: BoardState, action: BoardAction): BoardState {
  switch (action.type) {
    case "loaded":
      return { ...state, tickets: action.tickets };
    case "sync": {
      // A refetched snapshot is a set of upserts, not a reset: a card that
      // changed column still gets its shrink and grow animation, and a card
      // that disappeared takes its ghost with it.
      let next = state;
      for (const ticket of action.tickets) {
        next = upsertTicket(next, ticket, action.animate !== false);
      }
      const ids = new Set(action.tickets.map((ticket) => ticket.id));
      if (next.tickets.some((ticket) => !ids.has(ticket.id))) {
        next = {
          ...next,
          tickets: next.tickets.filter((ticket) => ids.has(ticket.id)),
          moves: next.moves.filter((move) => ids.has(move.ticket.id)),
        };
      }
      return next;
    }
    case "upsert":
      return upsertTicket(state, action.ticket, action.animate !== false);
    case "forget":
      if (!state.tickets.some((ticket) => ticket.id === action.ticketId)) return state;
      return {
        ...state,
        tickets: state.tickets.filter((ticket) => ticket.id !== action.ticketId),
        moves: state.moves.filter((move) => move.ticket.id !== action.ticketId),
      };
    case "out-finished": {
      let changed = false;
      const moves = state.moves.map((move) => {
        if (move.id !== action.id || move.phase !== "out") return move;
        changed = true;
        return { ...move, phase: "in" as const };
      });
      return changed ? { ...state, moves } : state;
    }
    case "in-finished": {
      const moves = state.moves.filter((move) => move.id !== action.id);
      return moves.length === state.moves.length ? state : { ...state, moves };
    }
    default:
      return state;
  }
}

/** A card as the column should draw it, with motion only while it is moving. */
export interface BoardCard {
  ticket: Ticket;
  motion?: { id: number; phase: "out" | "in" };
}

/**
 * The cards one column renders. A leaving ticket is hidden from its new column
 * and re-inserted into its old one, at the index it had there, until its shrink
 * finishes. An arriving ticket is marked so it grows when it mounts.
 */
export function cardsForColumn(
  columnId: ColumnId,
  tickets: Ticket[],
  moves: BoardMove[],
): BoardCard[] {
  const leaving = new Set(
    moves.filter((move) => move.phase === "out").map((move) => move.ticket.id),
  );
  const arriving = new Map(
    moves.filter((move) => move.phase === "in").map((move) => [move.ticket.id, move]),
  );

  const cards: BoardCard[] = [];
  for (const ticket of tickets) {
    if (leaving.has(ticket.id)) continue;
    if (columnForState(ticket.state)?.id !== columnId) continue;
    const move = arriving.get(ticket.id);
    cards.push({ ticket, motion: move ? { id: move.id, phase: "in" } : undefined });
  }

  const ghosts = moves
    .filter((move) => move.phase === "out" && move.from === columnId)
    .toSorted((a, b) => a.fromIndex - b.fromIndex);
  for (const ghost of ghosts) {
    cards.splice(Math.min(ghost.fromIndex, cards.length), 0, {
      ticket: ghost.ticket,
      motion: { id: ghost.id, phase: "out" },
    });
  }

  return cards;
}
