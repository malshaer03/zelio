// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { normaliseCard } from "../src/orchestrator/runtime.js";
import type { DraftCard } from "../src/orchestrator/types.js";
import { CHANGE_TYPES, ticketBranch } from "../src/run/change-type.js";
import { CardRow } from "../src/web/components/plan-panel.js";

/**
 * The type is a per-card choice, and the card editor is where a person can
 * correct the planner. These tests drive the editor the way a person does and
 * then follow the choice to the branch name, because a select the confirm path
 * ignores would look right and change nothing.
 */

const draft = (patch: Partial<DraftCard> = {}): DraftCard => ({
  id: "c1",
  title: "Show the search palette",
  goal: "Find a ticket from the keyboard.",
  out_of_scope: "Search over comments.",
  acceptance: "Typing filters the board; clearing restores it.",
  likely_files: ["src/web/App.tsx"],
  rationale: "You said finding a ticket is slow.",
  assumed: [],
  decided: [],
  type: "feat",
  ...patch,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(card: DraftCard, onChange: (patch: Partial<DraftCard>) => void) {
  act(() => {
    root.render(
      createElement(CardRow, {
        card,
        checked: true,
        gaps: [],
        onToggle: () => undefined,
        onChange,
        onRemove: () => undefined,
      }),
    );
  });
}

describe("choosing a card's type", () => {
  it("offers the planner's type in the editor and reports a correction", () => {
    const patches: Partial<DraftCard>[] = [];
    render(draft(), (patch) => patches.push(patch));

    const select = container.querySelector("select");
    expect(select).not.toBeNull();
    expect(select?.getAttribute("aria-label")).toBe("Type");
    expect((select as HTMLSelectElement).value).toBe("feat");
    expect(select?.querySelectorAll("option")).toHaveLength(CHANGE_TYPES.length);

    act(() => {
      const element = select as HTMLSelectElement;
      element.value = "fix";
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(patches).toEqual([{ type: "fix" }]);
  });

  it("turns a card corrected to fix into a ticket whose branch starts with fix/", () => {
    // What the editor reports is what the server normalises and stores, so the
    // same patch is carried to the ticket the confirm creates.
    const card = normaliseCard({ ...draft(), type: "fix" });
    expect(card.type).toBe("fix");

    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({
      title: card.title,
      goal: card.goal,
      out_of_scope: card.out_of_scope,
      acceptance: card.acceptance,
      likely_files: card.likely_files,
      type: card.type,
    });

    expect(db.getTicket(ticket.id)?.type).toBe("fix");
    expect(ticketBranch(ticket.id, db.getTicket(ticket.id) ?? ticket).startsWith("fix/")).toBe(
      true,
    );
  });

  it("still starts an untyped card on a branch with a known prefix", () => {
    // A card the planner left unlabelled, and a ticket from a board that
    // predates the column: the branch has to begin with a real type, never with
    // nothing, and the editor has to show the one that will be used.
    const card = normaliseCard(draft({ type: undefined }));
    expect(card.type).toBe("feat");

    const db = new ZelioDb(":memory:");
    const untitled = db.createTicket({ title: card.title });
    expect(untitled.type).toBeNull();

    for (const ticket of [untitled, db.createTicket({ title: card.title, type: card.type })]) {
      const branch = ticketBranch(ticket.id, ticket);
      expect(CHANGE_TYPES.some((type) => branch.startsWith(`${type}/`))).toBe(true);
    }
  });

  it("ignores a type the branch cannot use", () => {
    const card = normaliseCard({ ...draft(), type: "improvement" as never });

    expect(card.type).toBe("feat");
  });
});
