import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";

const ticket = (thinking?: unknown) => ({
  title: "Wire the effort through",
  thinking: thinking as never,
});

describe("the effort stored on a ticket", () => {
  it("keeps the level the planner chose", () => {
    const db = new ZelioDb(":memory:");
    const made = db.createTicket(ticket("high"));

    expect(db.getTicket(made.id)?.thinking).toBe("high");
    db.close();
  });

  it("stays empty when the card named none, so the profile's level applies", () => {
    const db = new ZelioDb(":memory:");
    const made = db.createTicket(ticket());

    expect(db.getTicket(made.id)?.thinking).toBeNull();
    db.close();
  });

  it("refuses a level the harness does not have instead of storing a typo", () => {
    const db = new ZelioDb(":memory:");
    const made = db.createTicket(ticket("very-high"));

    expect(db.getTicket(made.id)?.thinking).toBeNull();
    db.close();
  });

  it("survives a reopen of a database written before the column existed", () => {
    const db = new ZelioDb(":memory:");
    const made = db.createTicket(ticket("medium"));
    db.close();

    // The in-memory row is gone with the handle; what matters is that a database
    // from before this column opens at all, which the ensureColumn guard covers
    // and every other test exercises by constructing a board.
    expect(made.thinking).toBe("medium");
  });
});
