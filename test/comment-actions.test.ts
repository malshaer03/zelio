import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";

function setup() {
  const db = new ZelioDb(":memory:");
  const ticket = db.createTicket({ title: "Offer actions", likely_files: [] });
  return { db, ticketId: ticket.id, raw: (db as unknown as { db: DatabaseSync }).db };
}

const actions = {
  workflows: true,
  fixPrompt: "Add to AGENTS.md: read each file once.",
  issue: { title: "Guard blocks cat", body: "1 shell read blocked by the guard" },
};

describe("comment actions", () => {
  it("round-trips the actions a comment was written with", () => {
    const { db, ticketId } = setup();
    const written = db.addComment({
      ticket_id: ticketId,
      type: "system",
      author: "manager",
      text: "Workflow suggestion for In Progress",
      actions,
    });

    expect(written.actions).toEqual(actions);
    expect(db.listComments(ticketId)[0]?.actions).toEqual(actions);
  });

  it("leaves a plain comment without actions", () => {
    const { db, ticketId } = setup();
    db.addComment({ ticket_id: ticketId, type: "comment", author: "person", text: "Hello" });

    expect(db.listComments(ticketId)[0]?.actions).toBeUndefined();
  });

  it("reads a malformed actions column as no actions, not as an error", () => {
    const { db, ticketId, raw } = setup();
    const comment = db.addComment({
      ticket_id: ticketId,
      type: "system",
      author: "manager",
      text: "Broken row",
      actions,
    });

    for (const value of ["{not json", "[1,2]", '"text"', "null"]) {
      raw.prepare("UPDATE comments SET actions = ? WHERE id = ?").run(value, comment.id);
      expect(() => db.listComments(ticketId)).not.toThrow();
      expect(db.listComments(ticketId)[0]?.actions).toBeUndefined();
    }
  });

  it("merges the filed issue url into the stored actions", () => {
    const { db, ticketId } = setup();
    const comment = db.addComment({
      ticket_id: ticketId,
      type: "system",
      author: "manager",
      text: "Workflow suggestion for In Progress",
      actions,
    });

    const updated = db.setCommentIssueUrl(comment.id, "https://example.invalid/issues/7");

    expect(updated?.actions).toEqual({
      ...actions,
      issue: { ...actions.issue, url: "https://example.invalid/issues/7" },
    });
    expect(db.listComments(ticketId)[0]?.actions?.issue?.url).toBe(
      "https://example.invalid/issues/7",
    );
    expect(db.listComments(ticketId)[0]?.actions?.fixPrompt).toBe(actions.fixPrompt);
  });

  it("returns null when there is no comment or no issue draft to link", () => {
    const { db, ticketId } = setup();
    const plain = db.addComment({
      ticket_id: ticketId,
      type: "system",
      author: "manager",
      text: "No issue here",
      actions: { workflows: true },
    });

    expect(db.setCommentIssueUrl("missing-id", "https://example.invalid/issues/1")).toBeNull();
    expect(db.setCommentIssueUrl(plain.id, "https://example.invalid/issues/1")).toBeNull();
  });
});
