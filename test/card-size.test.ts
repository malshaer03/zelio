import { describe, expect, it } from "vitest";

import { MAX_CARD_CHECKS, acceptanceChecks, oversizedCards } from "../src/orchestrator/contract.js";
import { buildPrompt, normaliseCard } from "../src/orchestrator/runtime.js";

const card = (acceptance: string) => ({
  id: "c1",
  title: "Add a panel",
  goal: "Dock a panel.",
  out_of_scope: "Split panes.",
  acceptance,
  likely_files: ["src/web/App.tsx"],
  rationale: "asked for",
  assumed: [],
  decided: [],
});

describe("how big a card may be", () => {
  it("counts the behaviours a card separates with semicolons", () => {
    expect(acceptanceChecks("One; two; three.")).toEqual(["One", "two", "three"]);
  });

  it("counts a new capitalised sentence as its own check", () => {
    expect(acceptanceChecks("It docks. Typing pwd prints the root. It closes.")).toEqual([
      "It docks",
      "Typing pwd prints the root",
      "It closes",
    ]);
  });

  it("leaves a single-sentence criterion alone", () => {
    expect(acceptanceChecks("Each column is at least 300px wide.")).toEqual([
      "Each column is at least 300px wide",
    ]);
  });

  it("does not split on an abbreviation inside a sentence", () => {
    expect(acceptanceChecks("The run costs e.g. one dollar, not two.")).toHaveLength(1);
  });

  it("flags a card past the cap and leaves a card inside it", () => {
    const small = card("One; two; three; four.");
    const big = card("One; two; three; four; five.");

    expect(oversizedCards([small, big])).toEqual([
      { title: "Add a panel", checks: expect.any(Array) },
    ]);
    expect(MAX_CARD_CHECKS).toBe(4);
  });
});

describe("the planner is told its card is too big", () => {
  const plan = (acceptance: string) => ({ reply: "ok", questions: [], cards: [card(acceptance)] });

  it("names the count and the split in the draft it is editing", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "change it" }],
      "",
      plan("One; two; three; four; five; six."),
    );

    expect(prompt).toContain("TOO BIG: 6 checks");
    expect(prompt).toContain("at most 4 per card");
    expect(prompt).toContain("Split this into cards that each prove one behaviour");
  });

  it("says nothing about size for a card inside the cap", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "change it" }],
      "",
      plan("One; two; three; four."),
    );

    expect(prompt).not.toContain("TOO BIG");
  });
});

describe("the planner chooses the run's effort", () => {
  it("keeps a level the harness understands", () => {
    expect(normaliseCard({ thinking: "high" }).thinking).toBe("high");
  });

  it("drops a level that is not real rather than passing it through", () => {
    expect(normaliseCard({ thinking: "very" as never }).thinking).toBeUndefined();
  });

  it("shows the chosen level in the draft the planner edits", () => {
    const prompt = buildPrompt([{ role: "user", content: "change it" }], "", {
      reply: "ok",
      questions: [],
      cards: [{ ...card("One; two."), thinking: "high" }],
    });

    expect(prompt).toContain("thinking: high");
  });

  it("says default when the card carries no level", () => {
    const prompt = buildPrompt([{ role: "user", content: "change it" }], "", {
      reply: "ok",
      questions: [],
      cards: [card("One; two.")],
    });

    expect(prompt).toContain("thinking: default");
  });
});
