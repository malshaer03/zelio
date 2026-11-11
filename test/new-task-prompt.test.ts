import { describe, expect, it } from "vitest";

import { OUTPUT_CONTRACT, PLANNING_METHOD, TICKET_RULES } from "../src/orchestrator/contract.js";
import { NEW_TASK_INTAKE_PROMPT, NEW_TASK_PROMPT } from "../src/orchestrator/new-task-prompt.js";
import { ORCHESTRATOR_PROMPT } from "../src/orchestrator/prompt.js";
import { parsePlan } from "../src/orchestrator/runtime.js";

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

  it("teaches the same reading method before the card rules", () => {
    // What counts as knowing the repo is not door-specific. A prompt that
    // drafts from the description alone is the failure this block prevents.
    for (const prompt of [ORCHESTRATOR_PROMPT, NEW_TASK_PROMPT]) {
      expect(prompt).toContain(PLANNING_METHOD);
      expect(prompt.indexOf(PLANNING_METHOD)).toBeLessThan(prompt.indexOf(TICKET_RULES));
    }
    expect(PLANNING_METHOD).toContain("Find the nearest existing thing");
    expect(PLANNING_METHOD).toContain("Trace the path end to end");
    expect(PLANNING_METHOD).toContain("Name the proof path");
    expect(PLANNING_METHOD).toContain("Open what the scout cites");
    expect(PLANNING_METHOD).toContain("`explore`");
  });

  it("authorizes supporting verification and preserves integration ownership", () => {
    expect(TICKET_RULES).toContain("Tests are authorized supporting work");
    expect(TICKET_RULES).toContain("Navigation hints, not a permission boundary");
    for (const prompt of [ORCHESTRATOR_PROMPT, NEW_TASK_PROMPT]) {
      expect(prompt).toContain("who owns cross-card integration and final end-to-end verification");
      expect(prompt).toContain("Individual green cards do not prove the complete user flow");
    }
  });

  it("tells the planner to give each test file its own command", () => {
    expect(TICKET_RULES).toContain("Give each test file its own command");
    expect(TICKET_RULES).toContain("Do not repeat the workflow's own checks");
    expect(TICKET_RULES).toContain("at most eight");
  });

  it("keeps the exclusion rule in one place, not two", () => {
    // A field the wizard forgot to describe is a card that cannot pass the gate.
    expect(TICKET_RULES).toContain("out_of_scope");
    expect(TICKET_RULES).toContain("Never invent the user's acceptance criteria");
  });

  it("makes the non-negotiables part of what makes a card ready", () => {
    // The root cause of a bad PR is usually a card that only describes the
    // happy path. Both doors share these readiness checks, so neither can omit them.
    expect(TICKET_RULES).toContain("It names the invariant it could break");
    expect(TICKET_RULES).toContain("It has a failure case");
    expect(TICKET_RULES).toContain("The proof matches the claim");
    expect(TICKET_RULES).toContain("developer run does not receive that field");
    expect(TICKET_RULES).toContain("The resource boundary is explicit");
    expect(TICKET_RULES).toContain("a live run stopped");
    // Snapshotting a run's system prompt was a third check that left the output
    // contract: a card that changes what an agent is told names it in `assumed`
    // and still owes the invariant proof in acceptance.
    expect(TICKET_RULES).not.toContain("It records config that changes an agent");
    expect(TICKET_RULES).toContain("names the change in `assumed`");
    expect(TICKET_RULES).toContain("does not skip acceptance either");

    // The example is part of the contract too: it must model the failure path,
    // not just the successful click.
    expect(OUTPUT_CONTRACT).toContain("a failed query keeps the previous list");
  });

  it("handles run handoffs without turning uncertain status into ticket scope", () => {
    for (const prompt of [ORCHESTRATOR_PROMPT, NEW_TASK_PROMPT]) {
      expect(prompt).toContain(
        "A missing status or exhausted retry means only that no status was reported",
      );
      expect(prompt).toContain("the board may not expose run logs");
      expect(prompt).toContain("cheapest existing relevant verification command");
      expect(prompt).toContain("put unknown facts and guessed causes in `assumed`");
      expect(prompt).toContain(
        "add those lifecycle steps to acceptance only when the person explicitly asks",
      );
      expect(prompt).toContain(
        "If that committed work is complete and verified and only remote push or PR publishing fails",
      );
    }
    expect(PLANNING_METHOD).toContain("Do not invent completed work, a credentials failure");
    expect(TICKET_RULES).toContain(
      "A person reviews the work and decides whether a pull request should land.",
    );
    expect(TICKET_RULES).toContain(
      "the developer commits the work on the ticket branch, completes implementation and required verification",
    );
    expect(TICKET_RULES).toContain(
      "the developer reports Review with the observed failure, branch, commit, and recovery steps",
    );
    expect(TICKET_RULES).toContain(
      "If implementation is incomplete or required acceptance is unverified, the developer reports Blocked",
    );
  });

  it("keeps the example, the field rules, and the parser in sync", () => {
    // The example is the shape the model copies, so it goes through the same
    // parser the real answer does. A field added to the prose and forgotten in
    // the example fails here, not in production.
    const plan = parsePlan(OUTPUT_CONTRACT);
    const card = plan.cards[0]!;
    const question = plan.questions[0]!;

    expect(card.decided).toEqual(["acceptance: person chose case-insensitive matching"]);
    expect(card.assumed).toEqual(["out_of_scope: assumed comments and goals are not searched"]);
    expect(card.context).toEqual([
      "src/web/components/top-bar.tsx:41 — the search box already writes the filter to the URL",
      "reuse src/web/components/search-palette.tsx:41 — the palette already matches titles",
    ]);
    expect(question.derived).toBe(true);
    expect(question.evidence).toBe("src/db/db.ts:88 already has a digests table");
    expect(question.options[0]?.cost).toBe("+40 lines, db.ts, needs a backfill test");
    expect(question.options[0]?.recommended).toBe(true);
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
    // The card is still due this turn, but only after the repo has been read.
    expect(NEW_TASK_PROMPT).toContain("Read first, then draft in this turn");
    expect(NEW_TASK_PROMPT).toContain("Match the reading to the change");
    expect(NEW_TASK_PROMPT).not.toContain("Draft now, in this turn");
    // Work that already exists must not come back as a new card.
    expect(NEW_TASK_PROMPT).toContain("<board>");
  });

  it("stays a smaller document than the chat's, because it has less to say", () => {
    expect(NEW_TASK_PROMPT.length).toBeLessThan(ORCHESTRATOR_PROMPT.length);
  });
});

describe("the intake pass", () => {
  it("names the three decisions and carries the card and output rules", () => {
    expect(NEW_TASK_INTAKE_PROMPT).toContain("A change you can card now");
    expect(NEW_TASK_INTAKE_PROMPT).toContain("Questions for the person");
    expect(NEW_TASK_INTAKE_PROMPT).toContain("Research, then draft");
    expect(NEW_TASK_INTAKE_PROMPT).toContain(
      "You can name the files that change and the test that will prove it, even when that is two or three files.",
    );
    expect(NEW_TASK_INTAKE_PROMPT).toContain(
      "You cannot yet say where the change goes, or honest acceptance needs facts from parts of the repo you have not found.",
    );
    expect(NEW_TASK_INTAKE_PROMPT).not.toContain("It touches one screen, one route or one module");
    expect(NEW_TASK_INTAKE_PROMPT).toContain(TICKET_RULES);
    expect(NEW_TASK_INTAKE_PROMPT).toContain(OUTPUT_CONTRACT);
    expect(NEW_TASK_INTAKE_PROMPT).toContain(PLANNING_METHOD);
  });

  it("asks for the research field, and only for this pass", () => {
    expect(NEW_TASK_INTAKE_PROMPT).toContain("## Research field (this pass only)");
    expect(NEW_TASK_INTAKE_PROMPT).toContain('"research"');
    expect(NEW_TASK_INTAKE_PROMPT).toContain('"cards" is []');
    expect(NEW_TASK_PROMPT).not.toContain("Research field");
  });
});
