import { describe, expect, it } from "vitest";

import type { Ticket } from "../src/web/lib/api.js";
import { filterTickets } from "../src/web/components/search-palette.js";

function ticket(patch: Partial<Ticket> = {}): Ticket {
  return {
    id: "T-1",
    title: "Add a search palette",
    goal: "Find a ticket without scanning the columns.",
    out_of_scope: "Searching the goal.",
    acceptance: "The palette lists tickets.",
    likely_files: ["src/web/App.tsx"],
    attachments: [],
    state: "in_progress",
    profile: "developer",
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    confirmed_at: new Date().toISOString(),
    ...patch,
  };
}

const tickets = [
  ticket({ id: "T-1a", title: "Dark theme" }),
  ticket({ id: "T-2b", title: "Search palette", goal: "Dark room" }),
  ticket({ id: "T-3c", title: "Merge watch" }),
];

describe("filterTickets", () => {
  it("lists every ticket for an empty query", () => {
    expect(filterTickets(tickets, "")).toHaveLength(3);
    expect(filterTickets(tickets, "   ")).toHaveLength(3);
  });

  it("matches the title and the id, case-insensitively", () => {
    expect(filterTickets(tickets, "DARK").map((item) => item.id)).toEqual(["T-1a"]);
    expect(filterTickets(tickets, "t-2B").map((item) => item.id)).toEqual(["T-2b"]);
  });

  it("does not search the goal", () => {
    expect(filterTickets(tickets, "dark room")).toEqual([]);
  });

  it("returns no rows when nothing matches", () => {
    expect(filterTickets(tickets, "nothing like this")).toEqual([]);
  });

  it("handles an empty board", () => {
    expect(filterTickets([], "")).toEqual([]);
  });
});
