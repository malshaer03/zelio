import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { seedDemoBoard } from "../src/server/demo.js";

describe("demo board", () => {
  it("seeds once, so restarting --demo doesn't duplicate every card", () => {
    const db = new ZelioDb(":memory:");

    seedDemoBoard(db);
    const first = db.listTickets().length;
    seedDemoBoard(db);

    expect(first).toBeGreaterThan(0);
    expect(db.listTickets().length).toBe(first);
  });
});
