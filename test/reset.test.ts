import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";

function withTickets() {
  const db = new ZelioDb(":memory:");
  const draft = db.createTicket({ title: "Search the board" });
  const running = db.createTicket({
    title: "Add a dark theme",
    goal: "Dark board",
    out_of_scope: "Per-card themes",
    acceptance: "Toggle flips the board",
    likely_files: ["src/web/styles.css"],
  });
  db.confirmTicket(running.id);
  db.transition(running.id, "queued", { profile: "developer" });
  db.transition(running.id, "in_progress");
  db.addComment({ ticket_id: draft.id, type: "decision", text: "Keep it client-side." });
  db.appendMessage("user", "two cards please");
  db.appendMessage("assistant", "Here they are.");
  return { db, draft, running };
}

describe("resetting the board", () => {
  it("empties tickets and comments and reports what it removed", () => {
    const { db } = withTickets();

    // The two messages live in one conversation, and reset takes it with them.
    const before = { tickets: 2, comments: 1, messages: 2, conversations: 1 };
    expect(db.stats()).toEqual(before);
    expect(db.reset()).toEqual(before);
    expect(db.stats()).toEqual({ tickets: 0, comments: 0, messages: 0, conversations: 0 });
    expect(db.activeConversation().messages).toEqual([]);
  });

  it("names the tickets that would be lost, so the CLI can refuse", () => {
    const { db, running } = withTickets();
    expect(db.runningTickets().map((ticket) => ticket.id)).toEqual([running.id]);
  });
});
