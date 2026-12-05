import { describe, expect, it } from "vitest";

import { OUTPUT_CONTRACT, PLANNING_METHOD, TICKET_RULES } from "../src/orchestrator/contract.js";
import { NEW_TASK_INTAKE_PROMPT, NEW_TASK_PROMPT } from "../src/orchestrator/new-task-prompt.js";
import { ORCHESTRATOR_PROMPT } from "../src/orchestrator/prompt.js";
import { parsePlan } from "../src/orchestrator/runtime.js";
import { CODING_AGENT_PROMPT, PUBLISHING_FAILURE_RULE } from "../src/run/prompt.js";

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
      expect(prompt).toContain("identify affected existing workflows and their normal transitions");
      expect(prompt).toContain("observable evidence that those transitions remain usable");
      expect(prompt.indexOf(PLANNING_METHOD)).toBeLessThan(prompt.indexOf(TICKET_RULES));
    }
    expect(PLANNING_METHOD).toContain("Find the nearest existing thing");
    expect(PLANNING_METHOD).toContain("Trace the path end to end");
    expect(PLANNING_METHOD).toContain("Follow changed values to their effect");
    expect(PLANNING_METHOD).toContain("through the consumer to the behavior it controls");
    expect(PLANNING_METHOD).toContain("Name the proof path");
    expect(PLANNING_METHOD).toContain("Open what the scout cites");
    expect(PLANNING_METHOD).toContain("`explore`");
    expect(PLANNING_METHOD).toContain("## Bug reports");
    expect(PLANNING_METHOD).toContain("List every writer of a value the card changes or copies");
    expect(PLANNING_METHOD).toContain("a writer seen only as a grep line is unread");
    expect(PLANNING_METHOD).toContain("Explain when it does not happen");
    expect(PLANNING_METHOD).toContain("Acceptance starts with a reproduction");
  });

  it("authorizes supporting verification and preserves integration ownership", () => {
    expect(TICKET_RULES).toContain("Tests are authorized supporting work");
    expect(TICKET_RULES).toContain("Navigation hints, not a permission boundary");
    for (const prompt of [ORCHESTRATOR_PROMPT, NEW_TASK_PROMPT]) {
      expect(prompt).toContain("who owns cross-card integration and final end-to-end verification");
      expect(prompt).toContain("Individual green cards do not prove the complete user flow");
    }
  });

  it("puts a shared interface's contract, including any reply, on both cards", () => {
    // A split once named who owned the end-to-end check but never said which card
    // sent the reply the other card waited for, so the owner could only block.
    for (const prompt of [ORCHESTRATOR_PROMPT, NEW_TASK_PROMPT]) {
      expect(prompt).toContain("Cards that share an interface share its contract");
      expect(prompt).toContain("read the code on both sides before writing either card");
      expect(prompt).toContain("the reply is the producer card's work, not the consumer's");
    }
  });

  it("keeps the exclusion rule in one place, not two", () => {
    // A field the wizard forgot to describe is a card that cannot pass the gate.
    expect(TICKET_RULES).toContain("out_of_scope");
    expect(TICKET_RULES).toContain("Never invent the user's acceptance criteria");
  });

  it("makes the non-negotiables part of what makes a card ready", () => {
    // The root cause of a bad PR is usually a card that only describes the
    // happy path. Both doors share these readiness checks, so neither can omit them.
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

  it("asks only cards that touch them for the resource and invariant proofs", () => {
    // Every card used to restate the board's invariants. A UI tweak cannot
    // break status truth, and reasoning about it on every card was planner time
    // the run already covers in its own prompt.
    expect(TICKET_RULES).toContain("Only when the card's work calls for it");
    expect(TICKET_RULES).toContain("The board's invariants still win");
    expect(TICKET_RULES).toContain("`ZELIO_STATUS_URL`");
    expect(TICKET_RULES).not.toContain("It names the invariant it could break");
  });

  it("asks for a goal the developer can turn into its first tests", () => {
    // A one-line summary ("make the footer less cramped") left the developer
    // to guess what done looks like. Today / After / Done when names it.
    expect(TICKET_RULES).toContain(
      "`Today: <what they see or do now>. After: <what changes for them>. Done when:",
    );
    expect(TICKET_RULES).toContain("what the developer turns into its first tests");
    expect(TICKET_RULES).toContain("never a file or a function");
    // The example card models the shape, so the planner copies it.
    expect(OUTPUT_CONTRACT).toMatch(/"goal": "Today: [^"]+\. After: [^"]+\. Done when: [^"]+"/);
  });

  it("keeps acceptance to what a person observes, not how it is built", () => {
    expect(TICKET_RULES).toContain("two to four things a person could observe");
    expect(TICKET_RULES).toContain("one of them is a failure case");
    expect(TICKET_RULES).toContain(
      "function names, data shapes and test files belong to the developer",
    );
    expect(TICKET_RULES).toContain("never invent one");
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
    }
    expect(PLANNING_METHOD).toContain("Do not invent completed work, a credentials failure");
    // How a run commits, publishes and reports is the developer's rule, carried
    // by every developer prompt; the planner only keeps it out of acceptance.
    expect(TICKET_RULES).toContain("way past human review");
    expect(PUBLISHING_FAILURE_RULE).toContain("only push or PR publishing fails");
    expect(CODING_AGENT_PROMPT).toContain("A person reviews and merges.");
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
    expect(NEW_TASK_PROMPT).toContain("Use findings in `<research>` as a starting point");
    expect(NEW_TASK_PROMPT).toContain(
      "selection, storage or transport, consumer, and runtime effect",
    );
    expect(NEW_TASK_PROMPT).not.toContain("Draft now, in this turn");
    // Work that already exists must not come back as a new card.
    expect(NEW_TASK_PROMPT).toContain("<board>");
  });

  it("traces only the affected changed-value path, including linked repositories", () => {
    expect(NEW_TASK_PROMPT).toContain(
      "source through the affected consumers to its runtime effect",
    );
    expect(NEW_TASK_PROMPT).toContain("Open the source at each handoff on that path");
    expect(NEW_TASK_PROMPT).toContain("including in a linked repo when relevant");
    expect(NEW_TASK_PROMPT).toContain("Read no unrelated files");
  });

  it("caps each card at four checks and requires independent behavior boundaries to split", () => {
    expect(NEW_TASK_PROMPT).toContain("four acceptance checks maximum");
    expect(NEW_TASK_PROMPT).toContain("acceptance that can pass with its siblings reverted");
    expect(NEW_TASK_PROMPT).toContain("ask the person to choose a smaller outcome");
    expect(NEW_TASK_PROMPT).not.toContain("Sequential work is one card");
  });

  it("surfaces board lifecycle conflicts and preserves enforceable implementation constraints", () => {
    expect(TICKET_RULES).toContain("say so plainly in `reply` before they confirm");
    expect(TICKET_RULES).toContain("never promise that the board will honor the instruction");
    expect(TICKET_RULES).toContain("Preserve executable constraints on implementation");
  });

  it("stays a smaller document than the chat's, because it has less to say", () => {
    expect(NEW_TASK_PROMPT.length).toBeLessThan(ORCHESTRATOR_PROMPT.length);
  });
});

describe("the intake pass", () => {
  it("names the three decisions and carries the card and output rules", () => {
    expect(NEW_TASK_INTAKE_PROMPT).toContain("Do not read files, write cards, or list research");
    expect(NEW_TASK_INTAKE_PROMPT).toContain(OUTPUT_CONTRACT);
  });

  it("asks for the research field, and only for this pass", () => {
    expect(NEW_TASK_INTAKE_PROMPT).not.toContain("## Research field (this pass only)");
    expect(NEW_TASK_INTAKE_PROMPT).toContain("Cards must be []");
    expect(NEW_TASK_PROMPT).not.toContain("Research field");
  });
});
