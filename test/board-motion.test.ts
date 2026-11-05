import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Column } from "../src/web/components/column.js";
import { COLUMNS } from "../src/web/components/columns.js";
import type { State, Ticket } from "../src/web/lib/api.js";
import {
  EMPTY_BOARD,
  boardReducer,
  cardsForColumn,
  type BoardMove,
  type BoardState,
  type ColumnId,
} from "../src/web/lib/move-motion.js";

function ticket(id: string, state: State): Ticket {
  return {
    id,
    title: `Ticket ${id}`,
    goal: "Move between columns.",
    out_of_scope: "",
    acceptance: "",
    likely_files: [],
    attachments: [],
    state,
    profile: null,
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    confirmed_at: null,
  };
}

function load(...tickets: Ticket[]): BoardState {
  return boardReducer(EMPTY_BOARD, { type: "loaded", tickets });
}

function upsert(state: BoardState, next: Ticket, animate = true): BoardState {
  return boardReducer(state, { type: "upsert", ticket: next, animate });
}

function onlyMove(state: BoardState): BoardMove {
  const [move] = state.moves;
  if (!move) throw new Error("expected a move");
  return move;
}

/** The opening tag of the moving wrapper, for asserting its attributes. */
function motionTag(html: string, phase: "out" | "in"): string {
  const match = html.match(new RegExp(`<div data-move="${phase}"[^>]*>`));
  if (!match) throw new Error(`expected a ${phase} card`);
  return match[0];
}

/** The HTML one column renders for this board. */
function renderColumn(state: BoardState, columnId: ColumnId): string {
  const column = COLUMNS.find((entry) => entry.id === columnId);
  if (!column) throw new Error(`no column ${columnId}`);
  return renderToStaticMarkup(
    createElement(Column, {
      column,
      cards: cardsForColumn(columnId, state.tickets, state.moves),
      incoming: state.moves.filter((move) => move.phase === "out" && move.to === columnId).length,
      runStatuses: {},
      comments: {},
      onSelect: () => undefined,
      onNewTask: () => undefined,
      onMove: () => undefined,
    }),
  );
}

describe("moving a ticket between columns", () => {
  it("syncs a snapshot without losing a move's animation or a deleted card", () => {
    const loaded = load(ticket("T-1", "todo"), ticket("T-2", "todo"));
    const synced = boardReducer(loaded, {
      type: "sync",
      tickets: [ticket("T-1", "review"), ticket("T-2", "todo")],
      animate: true,
    });

    expect(synced.tickets.find((item) => item.id === "T-1")?.state).toBe("review");
    expect(synced.moves).toHaveLength(1);
    expect(synced.moves[0]?.ticket.id).toBe("T-1");

    const shrunk = boardReducer(synced, { type: "sync", tickets: [ticket("T-2", "todo")] });
    expect(shrunk.tickets.map((item) => item.id)).toEqual(["T-2"]);
    expect(shrunk.moves).toEqual([]);
  });
  it("does not animate the board's first paint or a brand-new card", () => {
    const loaded = load(ticket("T-1", "todo"), ticket("T-2", "review"));

    expect(loaded.moves).toEqual([]);

    // A ticket created straight into a column has no old column to leave.
    const created = upsert(loaded, ticket("T-3", "in_progress"));
    expect(created.moves).toEqual([]);
  });

  it("shrinks out of the old column before the card grows in the new one", () => {
    const loaded = load(ticket("T-1", "todo"));
    const moving = upsert(loaded, ticket("T-1", "in_progress"));
    const move = onlyMove(moving);

    expect(move).toMatchObject({ from: "todo", to: "in_progress", phase: "out" });
    // The ghost is the card as people last saw it, not its new state.
    expect(move.ticket.state).toBe("todo");

    // While the shrink plays the card is only in the column it is leaving.
    const leaving = cardsForColumn("todo", moving.tickets, moving.moves);
    expect(leaving.map((card) => card.ticket.id)).toEqual(["T-1"]);
    expect(leaving[0]?.motion?.phase).toBe("out");
    expect(cardsForColumn("in_progress", moving.tickets, moving.moves)).toEqual([]);

    // Once it is gone from the old column it grows in the new one.
    const arriving = boardReducer(moving, { type: "out-finished", id: move.id });
    expect(cardsForColumn("todo", arriving.tickets, arriving.moves)).toEqual([]);
    const grown = cardsForColumn("in_progress", arriving.tickets, arriving.moves);
    expect(grown.map((card) => card.ticket.id)).toEqual(["T-1"]);
    expect(grown[0]?.motion?.phase).toBe("in");

    // And when the grow ends the board is plain again.
    const settled = boardReducer(arriving, { type: "in-finished", id: move.id });
    expect(settled.moves).toEqual([]);
    expect(
      cardsForColumn("in_progress", settled.tickets, settled.moves)[0]?.motion,
    ).toBeUndefined();
  });

  it("does not animate a move that stays in the same column", () => {
    const loaded = load(ticket("T-1", "proposed"));
    const moved = upsert(loaded, ticket("T-1", "todo"));

    expect(moved.moves).toEqual([]);
    expect(cardsForColumn("todo", moved.tickets, moved.moves)).toHaveLength(1);
  });

  it("keeps the ghost where the card stood in its column", () => {
    const loaded = load(
      ticket("T-1", "todo"),
      ticket("T-2", "in_progress"),
      ticket("T-3", "todo"),
      ticket("T-4", "todo"),
    );
    const moving = upsert(loaded, ticket("T-3", "done"));

    // Indexes are column-local, so T-3 is the second card in To Do, not the
    // third card on the whole board.
    expect(onlyMove(moving).fromIndex).toBe(1);
    expect(
      cardsForColumn("todo", moving.tickets, moving.moves).map((card) => card.ticket.id),
    ).toEqual(["T-1", "T-3", "T-4"]);
  });

  it("keeps ghosts in order when two cards leave the same column", () => {
    const loaded = load(ticket("T-1", "todo"), ticket("T-2", "todo"), ticket("T-3", "todo"));
    const first = upsert(loaded, ticket("T-1", "done"));
    const second = upsert(first, ticket("T-2", "review"));

    expect(second.moves.map((move) => move.fromIndex)).toEqual([0, 1]);
    expect(
      cardsForColumn("todo", second.tickets, second.moves).map((card) => card.ticket.id),
    ).toEqual(["T-1", "T-2", "T-3"]);
  });

  it("lands a card retargeted mid-shrink in the newest column", () => {
    const loaded = load(ticket("T-1", "todo"));
    const leaving = upsert(loaded, ticket("T-1", "in_progress"));
    const retargeted = upsert(leaving, ticket("T-1", "review"));

    expect(retargeted.moves).toHaveLength(1);
    expect(onlyMove(retargeted)).toMatchObject({ from: "todo", to: "review", phase: "out" });

    const arriving = boardReducer(retargeted, {
      type: "out-finished",
      id: onlyMove(retargeted).id,
    });
    expect(cardsForColumn("review", arriving.tickets, arriving.moves)[0]?.motion?.phase).toBe("in");
  });

  it("shrinks out again when a growing card is moved once more", () => {
    const loaded = load(ticket("T-1", "todo"));
    const leaving = upsert(loaded, ticket("T-1", "in_progress"));
    const growing = boardReducer(leaving, { type: "out-finished", id: onlyMove(leaving).id });
    const again = upsert(growing, ticket("T-1", "review"));

    expect(onlyMove(again)).toMatchObject({
      from: "in_progress",
      to: "review",
      phase: "out",
    });
    expect(cardsForColumn("in_progress", again.tickets, again.moves)[0]?.motion?.phase).toBe("out");
  });

  it("does not restart a running move when an unrelated ticket updates", () => {
    const loaded = load(ticket("T-1", "todo"), ticket("T-2", "todo"));
    const moving = upsert(loaded, ticket("T-1", "done"));
    const edited = upsert(moving, { ...ticket("T-2", "todo"), title: "Edited" });

    expect(edited.moves).toBe(moving.moves);
  });

  it("skips the animation when motion is reduced", () => {
    const loaded = load(ticket("T-1", "todo"));
    const moved = upsert(loaded, ticket("T-1", "done"), false);

    expect(moved.moves).toEqual([]);
    expect(cardsForColumn("done", moved.tickets, moved.moves)).toHaveLength(1);
  });

  it("drops the ghost when the ticket is deleted mid-move", () => {
    const loaded = load(ticket("T-1", "todo"));
    const moving = upsert(loaded, ticket("T-1", "done"));
    const deleted = boardReducer(moving, { type: "forget", ticketId: "T-1" });

    expect(deleted.tickets).toEqual([]);
    expect(deleted.moves).toEqual([]);
  });
});

describe("the columns during a move", () => {
  it("marks the outgoing ghost and hides it from assistive tech", () => {
    const moving = upsert(load(ticket("T-1", "todo")), ticket("T-1", "done"));
    const html = renderColumn(moving, "todo");

    expect(motionTag(html, "out")).toContain('aria-hidden="true"');
    expect(html).toContain("card-move-out");
    // The destination is still empty, so nothing there is marked yet.
    expect(renderColumn(moving, "done")).not.toContain('data-move="in"');
  });

  it("marks the arriving card for its grow", () => {
    const moving = upsert(load(ticket("T-1", "todo")), ticket("T-1", "done"));
    const arriving = boardReducer(moving, { type: "out-finished", id: onlyMove(moving).id });
    const html = renderColumn(arriving, "done");

    expect(motionTag(html, "in")).not.toContain("aria-hidden");
    expect(html).toContain("card-move-in");
  });

  it("does not flash the empty note in the column a card is entering", () => {
    const moving = upsert(load(ticket("T-1", "todo")), ticket("T-1", "done"));

    // Complete is empty while T-1 shrinks, but it is not "Nothing merged yet."
    expect(renderColumn(moving, "done")).not.toContain("Nothing merged yet.");
  });
});
