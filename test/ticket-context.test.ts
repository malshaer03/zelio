import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { MAX_CARD_CONTEXT, MAX_CONTEXT_CHARS } from "../src/orchestrator/contract.js";
import { normaliseCard } from "../src/orchestrator/runtime.js";
import {
  CODING_AGENT_PROMPT,
  COMMENT_AGENT_PROMPT,
  PUBLISHING_FAILURE_RULE,
  RESUME_PROMPT,
  buildCommentPrompt,
  buildTicketPrompt,
} from "../src/run/prompt.js";

const context = [
  "src/auth/validate.ts:42 — Session.user is undefined when the token outlives the session",
  "reuse src/auth/errors.ts:18 expiredSession(); do not add a second error type",
];

function made(extra: { context?: string[]; plan?: string } = {}) {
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

  it("includes the complete plan once on initial and retry prompts", () => {
    const plan = `## Code paths\n${"observed path ".repeat(600)}PLAN_END`;
    const ticket = made({ plan });
    const initial = buildTicketPrompt(ticket);
    const retry = buildTicketPrompt(ticket, { number: 2, of: 3 });
    expect(initial).toContain("PLAN_END");
    expect(retry).toContain("PLAN_END");
    expect(initial.match(/## Planner handoff/g)).toHaveLength(1);
  });

  it("omits an empty context block rather than printing a heading with nothing under it", () => {
    expect(buildTicketPrompt(made())).not.toContain("Context:");
  });

  it("directs initial developers to continue useful work and reserves Blocked for real obstacles", () => {
    const prompt = buildTicketPrompt(made());
    expect(prompt).toContain("board explicitly authorizes you to commit this ticket's changes");
    expect(prompt).toContain("push that branch, and open or update its pull request against main");
    expect(prompt).toContain("does not include merging the pull request, pushing to main");
    expect(prompt).toContain("Use report_result to report the ticket for review");
    expect(prompt).toContain("controller writes the final comment and transition");
    expect(prompt).not.toContain("stop so the person can review the diff");
    expect(prompt).toContain(
      "Continue while useful, authorized implementation or verification remains",
    );
    expect(prompt).toContain(
      "Incomplete or unverified work prohibits Review, but is not by itself grounds to stop",
    );
    expect(prompt).toContain(
      "Blocked is only for a concrete obstacle preventing further safe progress",
    );
    expect(prompt).toContain("specific unblock condition");
  });

  it("keeps the finish lifecycle directive on retries", () => {
    const prompt = buildTicketPrompt(made(), { number: 2, of: 2 });
    expect(prompt).toContain("This is a retry");
    expect(prompt).toContain("Do not stop without reporting the ticket status");
    expect(prompt).toContain(PUBLISHING_FAILURE_RULE);
    expect(prompt).toContain("Continue useful, authorized implementation and verification");
    expect(prompt).toContain(
      "complexity, multiple files, or remaining work are not reasons to stop",
    );
  });

  it("keeps resume and comment continuation instructions focused on completing work", () => {
    expect(RESUME_PROMPT).toContain("Continue from the step you were on");
    expect(RESUME_PROMPT).toContain("Nothing about the job changed");
    expect(RESUME_PROMPT).toContain(
      "incomplete or unverified work prohibits Review but is not by itself grounds to stop",
    );
    const ticket = made({ plan: "## Invariants\nKeep the retry idempotent." });
    const comment = {
      id: "comment-1",
      ticket_id: ticket.id,
      author: "person",
      type: "comment" as const,
      text: "Please continue implementation",
      blocker_kind: null,
      created_at: new Date().toISOString(),
    };
    for (const prompt of [
      buildCommentPrompt(ticket, comment),
      buildCommentPrompt({ ...ticket, state: "blocked" as const }, comment),
    ]) {
      expect(prompt).toContain("Keep the retry idempotent.");
      expect(prompt).toContain("verify its claims against current code");
      expect(prompt).toContain("continue");
      expect(prompt).toContain("multiple files, or remaining work are not reasons to stop");
      expect(prompt).toContain("specific unblock condition");
    }
  });

  it("keeps publishing-failure reporting consistent across developer prompt paths", () => {
    const ticket = made();
    const comment = { author: "person", text: "Please update this" } as const;
    const commentPrompt = buildCommentPrompt(ticket, {
      id: "comment-1",
      ticket_id: ticket.id,
      author: comment.author,
      type: "comment",
      text: comment.text,
      blocker_kind: null,
      created_at: new Date().toISOString(),
    });

    for (const prompt of [
      CODING_AGENT_PROMPT,
      RESUME_PROMPT,
      COMMENT_AGENT_PROMPT,
      commentPrompt,
    ]) {
      expect(prompt).toContain(PUBLISHING_FAILURE_RULE);
      expect(prompt).toContain("report Review");
      expect(prompt).toContain("Blocked is only for a concrete obstacle");
      expect(prompt).toContain("commit SHA");
    }
    expect(RESUME_PROMPT).toContain("finish reporting and trace");
    expect(buildTicketPrompt(ticket, { number: 2, of: 2 })).toContain("finish reporting and trace");
    expect(buildTicketPrompt(ticket)).toContain(PUBLISHING_FAILURE_RULE);
  });

  it("lets a newer comment override the ticket's stale scope", () => {
    const ticket = {
      ...made(),
      out_of_scope: "Chips for the other states.",
      acceptance: "Cards in the done state still render their chip.",
    };
    const prompt = buildCommentPrompt(ticket, {
      id: "comment-1",
      ticket_id: ticket.id,
      author: "user",
      type: "comment",
      text: "in general don't show the status chip",
      blocker_kind: null,
      created_at: new Date().toISOString(),
    });
    expect(prompt).toContain("The comment is newer than the Out of scope and Acceptance lines");
    expect(prompt).toContain("the comment wins");
    expect(prompt).toContain("which ticket lines you set aside");
    expect(COMMENT_AGENT_PROMPT).toContain("The comment is newer than the ticket text");
    expect(COMMENT_AGENT_PROMPT).not.toContain("does not replace the ticket");
  });

  it("treats an unblock as implementation work, not a review handoff", () => {
    const ticket = { ...made(), state: "blocked" as const };
    const prompt = buildCommentPrompt(ticket, {
      id: "comment-1",
      ticket_id: ticket.id,
      author: "user",
      type: "comment",
      text: "You are authorized to change the build config",
      blocker_kind: null,
      created_at: new Date().toISOString(),
    });
    expect(prompt).toContain("continue implementing the original ticket");
    expect(prompt).toContain("A failed check is feedback");
    expect(prompt).toContain("Do not stop at acknowledging the instruction");
    expect(prompt).toContain("A comment or final message is not a status report");
    expect(prompt).toContain(
      "Blocked is only for a concrete obstacle preventing further safe progress",
    );
    expect(prompt).not.toContain("Answer a question, or make the requested change");
    expect(prompt).toContain(PUBLISHING_FAILURE_RULE);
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
