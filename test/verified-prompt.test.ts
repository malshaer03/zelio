import { describe, expect, it } from "vitest";

import type { Comment, Ticket } from "../src/db/db.js";
import {
  buildCommentPrompt,
  buildTicketPrompt,
  CODING_AGENT_PROMPT,
  VERIFIED_CODING_AGENT_PROMPT,
} from "../src/run/prompt.js";
import { buildRunSystemPrompt, renderWorkflowSection } from "../src/run/workflow.js";

const check = { label: "unit", command: "pnpm test test/a.test.ts" };

const WORKFLOW = {
  checks: [{ label: "types", command: "pnpm typecheck" }],
  notes: "Use conventional commits.",
  askFirst: ["Schema changes"],
};

function ticketWith(verify: Array<{ label: string; command: string }>, state = "todo"): Ticket {
  return {
    id: "t-1",
    title: "Add the thing",
    goal: "Make the thing work",
    context: [],
    out_of_scope: "Everything else",
    acceptance: "The thing works",
    likely_files: ["src/thing.ts"],
    attachments: [],
    verify,
    state,
  } as unknown as Ticket;
}

const comment = {
  id: "c-1",
  author: "mo",
  type: "comment",
  text: "Please rename it",
} as unknown as Comment;

describe("verified ticket prompts", () => {
  it("requires both developers to investigate and verify affected workflow regressions", () => {
    for (const prompt of [CODING_AGENT_PROMPT, VERIFIED_CODING_AGENT_PROMPT]) {
      expect(prompt).toContain("verify their normal transitions remain usable");
      expect(prompt).toContain("even when written acceptance omitted them");
      expect(prompt).toContain("one ticket in one git worktree");
    }
  });
  it("ends the developer turn instead of asking for publishing", () => {
    const prompt = buildTicketPrompt(ticketWith([check]));

    expect(prompt).toContain(
      "Implement this ticket in the current worktree until the Verify commands above pass.",
    );
    expect(prompt).not.toContain("report_result");
    expect(prompt).not.toContain("git push");
    expect(prompt).not.toContain("gh pr create");
    expect(prompt).not.toContain("complete the board's ticket lifecycle");
  });

  it("keeps the lifecycle paragraph for tickets without Verify", () => {
    const prompt = buildTicketPrompt(ticketWith([]));

    expect(prompt).toContain("then complete the board's ticket lifecycle");
    expect(prompt).toContain("report_result");
  });

  it("retries a verified ticket without publishing instructions", () => {
    const prompt = buildTicketPrompt(ticketWith([check]), { number: 2, of: 3 });

    expect(prompt).toContain(
      "An earlier attempt at this ticket ended before the board's checks passed.",
    );
    expect(prompt).not.toContain("report_result");
    expect(prompt).not.toContain("publishing fails");
    expect(prompt).not.toContain("git push");
  });

  it("keeps the unverified retry text unchanged", () => {
    const prompt = buildTicketPrompt(ticketWith([]), { number: 2, of: 3 });

    expect(prompt).toContain("ended without reporting a status");
    expect(prompt).toContain("report_result");
  });

  it("swaps publishing instructions in comment and unblock runs", () => {
    const working = buildCommentPrompt(ticketWith([check]), comment);
    expect(working).toContain("then end your turn");
    expect(working).not.toContain("report the ticket for review");
    expect(working).not.toContain("git push");
    expect(working).not.toContain("publishing fails");

    const unblock = buildCommentPrompt(ticketWith([check], "blocked"), comment);
    expect(unblock).toContain("End your turn once the Verify commands pass");
    expect(unblock).not.toContain("Report Review only after");
    expect(unblock).not.toContain("publishing fails");
    expect(unblock).toContain("Blocked is only for a concrete obstacle preventing");

    const plain = buildCommentPrompt(ticketWith([]), comment);
    expect(plain).toContain("then report the ticket for review");
  });

  it("gives the verified developer a prompt that never asks for publishing", () => {
    const prompt = VERIFIED_CODING_AGENT_PROMPT;

    expect(prompt).not.toContain("git push");
    expect(prompt).not.toContain("gh pr create");
    expect(prompt).not.toContain("ready_for_review");
    expect(prompt).toContain("end your turn");
    expect(prompt).toContain('Use `report_result` with outcome "blocked" only when');
    expect(prompt).toContain("## Destructive changes");
    expect(prompt).toContain("Never switch branches.");
    expect(prompt).toContain("Put independent tool calls in one turn.");
    expect(prompt).toContain("outcome the acceptance describes");
    expect(prompt).toContain("user-visible outcome");
    expect(prompt).toContain("Passing commands are required evidence");
    expect(prompt).toContain("name any requirement that remains unverified");
  });

  it("keeps the plain developer prompt's sections and publishing rules", () => {
    expect(CODING_AGENT_PROMPT).toContain("## Destructive changes\n\nBefore deleting, moving");
    expect(CODING_AGENT_PROMPT).toContain("## Branch and pull request");
    expect(CODING_AGENT_PROMPT).toContain("git push -u origin HEAD");
  });

  it("forbids reverting base work on a review finding", () => {
    for (const prompt of [CODING_AGENT_PROMPT, VERIFIED_CODING_AGENT_PROMPT]) {
      expect(prompt).toContain("A review finding never authorizes deleting committed work");
    }
  });

  it("traces changed settings to runtime behavior in both developer prompts", () => {
    for (const prompt of [CODING_AGENT_PROMPT, VERIFIED_CODING_AGENT_PROMPT]) {
      expect(prompt).toContain("start at the user action or source that sets it");
      expect(prompt).toContain("trace only the affected path through storage or transport");
      expect(prompt).toContain("Verification must exercise that actual path");
      expect(prompt).toContain("does not prove the requested behavior");
    }
  });

  it("renders verified developer rules only when asked", () => {
    const verified = buildRunSystemPrompt(
      VERIFIED_CODING_AGENT_PROMPT,
      "in_progress",
      WORKFLOW,
      undefined,
      { verified: true },
    );
    expect(verified).toContain("- End your turn when the Verify commands pass.");
    expect(verified).toContain(
      "- Use report_result only for blocked. Blocked is only for a concrete obstacle",
    );
    expect(verified).toContain(
      "The board also runs these after your turn ends, together with the ticket's Verify commands.",
    );
    expect(verified).not.toContain("Commit and push the ticket branch");
    expect(verified).not.toContain("Use report_result (or the scoped");

    const section = renderWorkflowSection("in_progress", WORKFLOW, { verified: true });
    expect(section).not.toContain("git push");
    expect(section).not.toContain("gh pr create");

    const plain = buildRunSystemPrompt(CODING_AGENT_PROMPT, "in_progress", WORKFLOW);
    expect(plain).toContain("Commit and push the ticket branch");
    expect(plain).toContain("Repository instructions define baseline verification");
  });

  it("does not change the review section for verified runs", () => {
    expect(renderWorkflowSection("review", WORKFLOW, { verified: true })).toBe(
      renderWorkflowSection("review", WORKFLOW),
    );
  });
});
