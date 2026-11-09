import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { MAX_CARD_CONTEXT, MAX_CONTEXT_CHARS } from "../src/orchestrator/contract.js";
import { normaliseCard } from "../src/orchestrator/runtime.js";
import { buildTicketPrompt } from "../src/run/prompt.js";

const context = [
  "src/auth/validate.ts:42 — Session.user is undefined when the token outlives the session",
  "reuse src/auth/errors.ts:18 expiredSession(); do not add a second error type",
];

function made(extra: { context?: string[] } = {}) {
  const db = new ZelioDb(":memory:");
  return db.createTicket({
    title: "Fix expiry",
    goal: "An expired session is rejected",
    out_of_scope: "Refresh tokens",
    acceptance: "An expired session returns 401 with 'Session expired'",
    likely_files: ["src/auth/validate.ts"],
    ...extra,
  });
}

describe("the planner's context handoff", () => {
  it("stores the facts and sends them to the developer", () => {
    const ticket = made({ context });
    expect(ticket.context).toEqual(context);

    const prompt = buildTicketPrompt(ticket);
    expect(prompt).toContain("Context:");
    for (const line of context) expect(prompt).toContain(line);
  });

  it("omits an empty context block rather than printing a heading with nothing under it", () => {
    expect(buildTicketPrompt(made())).not.toContain("Context:");
  });

  it("directs the developer through the ticket finish lifecycle", () => {
    const prompt = buildTicketPrompt(made());
    expect(prompt).toContain("board explicitly authorizes you to commit this ticket's changes");
    expect(prompt).toContain("push that branch, and open or update its pull request against main");
    expect(prompt).toContain("does not include merging the pull request, pushing to main");
    expect(prompt).toContain("Leave the required done comment and report the ticket for review");
    expect(prompt).toContain("If you cannot proceed, report a blocker with the reason");
    expect(prompt).not.toContain("stop so the person can review the diff");
  });

  it("keeps the finish lifecycle directive on retries", () => {
    const prompt = buildTicketPrompt(made(), { number: 2, of: 2 });
    expect(prompt).toContain("This is a retry");
    expect(prompt).toContain(
      "Do not stop after implementation without reporting the ticket status",
    );
  });

  it("clamps the planner's context at the parser, not in the prompt", () => {
    const card = normaliseCard({
      title: "A ticket",
      goal: "Do the thing",
      out_of_scope: "The other thing",
      acceptance: "The thing happens",
      likely_files: ["src/thing.ts"],
      context: Array.from(
        { length: MAX_CARD_CONTEXT + 4 },
        (_, index) => `fact ${index} ${"x".repeat(MAX_CONTEXT_CHARS + 40)}`,
      ),
    });

    expect(card.context).toHaveLength(MAX_CARD_CONTEXT);
    for (const line of card.context ?? []) {
      expect(line.length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS);
    }
  });

  it("clips a long fact at a word boundary, not in the middle of a word", () => {
    const card = normaliseCard({
      title: "A ticket",
      goal: "Do the thing",
      out_of_scope: "The other thing",
      acceptance: "The thing happens",
      likely_files: ["src/thing.ts"],
      context: ["alpha ".repeat(200)],
    });

    const line = card.context?.[0] ?? "";
    expect(line.length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS);
    expect(line).toMatch(/alpha…$/);
  });

  it("keeps the facts when a parked ticket is refilled", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({
      title: "Fix expiry",
      goal: "",
      out_of_scope: "",
      acceptance: "",
      likely_files: [],
      context,
    });

    const filled = db.updateSpec(ticket.id, {
      goal: "An expired session is rejected",
      out_of_scope: "Refresh tokens",
      acceptance: "An expired session returns 401",
      likely_files: ["src/auth/validate.ts"],
    });

    expect(filled?.context).toEqual(context);
  });
});
