import { describe, expect, it } from "vitest";

import {
  crossesPanel,
  nudgeTitle,
  watchPushNudges,
  type PushNudge,
} from "../src/cloud/push-nudge.js";
import { ZelioDb } from "../src/db/db.js";
import { STATES } from "../src/db/lifecycle.js";
import { isColumnMove } from "../src/web/lib/notifications.js";

function newTicket(db: ZelioDb, title = "Move me"): string {
  return db.createTicket({
    title,
    goal: "A card moves.",
    out_of_scope: "Push content.",
    acceptance: "One nudge.",
    likely_files: ["src/cloud/push-nudge.ts"],
  }).id;
}

/** Every pair the server can see must agree with the bell's five panels. */
describe("panel crossings", () => {
  it("matches the client's isColumnMove for every state pair", () => {
    for (const from of STATES) {
      for (const to of STATES) {
        expect(crossesPanel(from, to), `${from} → ${to}`).toBe(isColumnMove(from, to));
      }
    }
  });
});

describe("watchPushNudges", () => {
  it("says which ticket moved and where from and to", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db, "Move me");
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });

    const moves: PushNudge[] = [];
    watchPushNudges(db, (move) => moves.push(move));

    db.transition(ticket, "in_progress");
    db.transition(ticket, "review");
    expect(moves).toHaveLength(2);
    expect(moves[0]).toEqual({
      ticketId: ticket,
      title: "Move me",
      from: "queued",
      to: "in_progress",
    });
    expect(moves[1]).toEqual({
      ticketId: ticket,
      title: "Move me",
      from: "in_progress",
      to: "review",
    });
  });

  it("names the moved ticket's id, not the one next to it on the board", () => {
    const db = new ZelioDb(":memory:");
    const first = newTicket(db, "First");
    const second = newTicket(db, "Second");
    for (const ticket of [first, second]) {
      db.confirmTicket(ticket);
      db.transition(ticket, "queued", { profile: "developer" });
    }

    const moves: PushNudge[] = [];
    watchPushNudges(db, (move) => moves.push(move));

    db.transition(second, "in_progress");
    expect(moves.map((move) => move.ticketId)).toEqual([second]);
  });

  it("clips a long title to one line and leaves a 60-character one alone", () => {
    const db = new ZelioDb(":memory:");
    const long = newTicket(db, "L".repeat(61));
    const exact = newTicket(db, "E".repeat(60));
    const moves: PushNudge[] = [];
    watchPushNudges(db, (move) => moves.push(move));

    for (const ticket of [long, exact]) {
      db.confirmTicket(ticket);
      db.transition(ticket, "queued", { profile: "developer" });
    }
    // proposed → todo → queued stays in the To Do panel: no nudge either time.
    expect(moves).toEqual([]);

    for (const ticket of [long, exact]) db.transition(ticket, "in_progress");
    expect(moves.map((move) => move.title)).toEqual([`${"L".repeat(59)}…`, "E".repeat(60)]);
  });

  it("nudgeTitle keeps 60 characters and clips 61", () => {
    expect(nudgeTitle("A".repeat(60))).toBe("A".repeat(60));
    expect(nudgeTitle("A".repeat(61))).toBe(`${"A".repeat(59)}…`);
    expect(nudgeTitle("A".repeat(61))).toHaveLength(60);
  });

  it("nudges only when a card crosses a panel", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    let nudges = 0;
    watchPushNudges(db, () => (nudges += 1));

    // proposed → todo → queued all render in the same To Do panel.
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });
    expect(nudges).toBe(0);

    db.transition(ticket, "in_progress");
    expect(nudges).toBe(1);

    db.transition(ticket, "blocked", {
      blocker_kind: "needs_human",
      blocker_reason: "a human is needed",
    });
    expect(nudges).toBe(2);

    db.transition(ticket, "in_progress");
    db.transition(ticket, "review");
    expect(nudges).toBe(4);
  });

  it("nudges when a stalled run escalates a card to blocked", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });
    db.transition(ticket, "in_progress");

    let nudges = 0;
    watchPushNudges(db, () => (nudges += 1));

    // This is the transition RunManager.escalate() makes after the last attempt
    // ends without a status. Nothing in the web app caused it.
    db.transition(ticket, "blocked", {
      blocker_kind: "decision",
      blocker_reason: "the agent ended without reporting a status",
    });
    expect(nudges).toBe(1);
  });

  it("stays quiet for comments, deletions and a pre-existing board", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });
    db.transition(ticket, "in_progress");
    db.transition(ticket, "review");

    let nudges = 0;
    watchPushNudges(db, () => (nudges += 1));

    db.addComment({ ticket_id: ticket, type: "comment", text: "still looking" });
    expect(nudges).toBe(0);

    db.deleteTicket(ticket);
    expect(nudges).toBe(0);
  });

  it("never nudges for a cancelled card, which has no panel", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    let nudges = 0;
    watchPushNudges(db, () => (nudges += 1));

    db.transition(ticket, "cancelled");
    expect(nudges).toBe(0);
  });

  it("stops after the returned unsubscribe runs", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    let nudges = 0;
    const stop = watchPushNudges(db, () => (nudges += 1));

    stop();
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });
    db.transition(ticket, "in_progress");
    expect(nudges).toBe(0);
  });
});
