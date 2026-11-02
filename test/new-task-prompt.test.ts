import { describe, expect, it } from "vitest";

import { OUTPUT_CONTRACT, TICKET_RULES } from "../src/orchestrator/contract.js";
import { NEW_TASK_PROMPT } from "../src/orchestrator/new-task-prompt.js";
import { ORCHESTRATOR_PROMPT } from "../src/orchestrator/prompt.js";

/**
 * Two doors, two doctrines, one contract. These tests pin the split: what must
 * be shared (the JSON the parser reads, the rules that make a card checkable),
 * and what must not be (a chat's habits leaking into a dialog that has no chat).
 */
describe("what both planners share", () => {
  it("carries the same card rules and the same output block", () => {
    for (const prompt of [ORCHESTRATOR_PROMPT, NEW_TASK_PROMPT]) {
      expect(prompt).toContain(TICKET_RULES);
      expect(prompt).toContain(OUTPUT_CONTRACT);
      expect(prompt).toContain('"questions"');
      expect(prompt).toContain('"cards"');
    }
  });

  it("keeps the exclusion rule in one place, not two", () => {
    // A field the wizard forgot to describe is a card that cannot pass the gate.
    expect(TICKET_RULES).toContain("out_of_scope");
    expect(TICKET_RULES).toContain("Never invent the user's acceptance criteria");
  });

  it("makes the non-negotiables part of what makes a card ready", () => {
    // The root cause of a bad PR is usually a card that only describes the
    // happy path. Both doors share these three checks, so neither can omit them.
    expect(TICKET_RULES).toContain("It names the invariant it could break");
    expect(TICKET_RULES).toContain("It has a failure case");
    expect(TICKET_RULES).toContain("It records config that changes an agent");

    // The example is part of the contract too: it must model the failure path,
    // not just the successful click.
    expect(OUTPUT_CONTRACT).toContain("a failed query keeps the previous list");
  });
});

describe("what the wizard's planner must not inherit", () => {
  it("does not carry the chat's drafting rules", () => {
    // "Conversation is the default" is the opposite of this door's job: the
    // card is due in this turn.
    expect(NEW_TASK_PROMPT).not.toContain("## When to draft");
    expect(NEW_TASK_PROMPT).not.toContain("Conversation is the default");
    expect(NEW_TASK_PROMPT).not.toContain("## Refining a draft");
    expect(NEW_TASK_PROMPT).not.toContain("<handoff");
  });

  it("does not carry the chat's web and handoff doctrine", () => {
    expect(NEW_TASK_PROMPT).not.toContain("## Outside this repo");
    expect(NEW_TASK_PROMPT).not.toContain("## Fresh or empty repo");
  });

  it("says the one thing that door needs instead", () => {
    expect(NEW_TASK_PROMPT).toContain("There is no earlier conversation");
    expect(NEW_TASK_PROMPT).toContain("Draft now, in this turn");
    // Work that already exists must not come back as a new card.
    expect(NEW_TASK_PROMPT).toContain("<board>");
  });

  it("stays a smaller document than the chat's, because it has less to say", () => {
    expect(NEW_TASK_PROMPT.length).toBeLessThan(ORCHESTRATOR_PROMPT.length);
  });
});
