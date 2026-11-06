import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TicketCard } from "../src/web/components/ticket-card.js";
import type { RunStatus, State, Ticket } from "../src/web/lib/api.js";

function ticket(patch: Partial<Ticket> = {}): Ticket {
  return {
    id: "T-1",
    title: "Add a settings rail tab",
    goal: "Read a card without opening it.",
    out_of_scope: "Changing the ticket panel.",
    acceptance: "The card says what it is and what state it is in.",
    likely_files: ["src/web/components/ticket-card.tsx"],
    attachments: [],
    state: "todo" as State,
    profile: "developer",
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    confirmed_at: null,
    ...patch,
  };
}

function live(patch: Partial<RunStatus> = {}): RunStatus {
  return {
    ticketId: "T-1",
    runId: "run-1",
    label: "Running pnpm check",
    tool: null,
    startedAt: Date.UTC(2026, 0, 1),
    phase: "running",
    ...patch,
  };
}

function card(patch: Partial<Ticket> = {}, run?: RunStatus): string {
  return renderToStaticMarkup(createElement(TicketCard, { ticket: ticket(patch), run }));
}

describe("the card's meta row", () => {
  it("is gone, so no chip and no icon box is emitted", () => {
    const html = card();

    expect(html).not.toContain("data-chip");
    expect(html).not.toContain("size-8");
  });

  it("takes the assignee, timer, cost, created-date and likely-files hover text with it", () => {
    // A card with a run and a profile has every fact the old chips read.
    const html = card({ state: "done", profile: "developer" }, live({ phase: "done" }));

    expect(html).not.toContain("Unassigned");
    expect(html).not.toContain('title="developer"');
    expect(html).not.toContain("No run yet");
    expect(html).not.toContain("Cost not reported");
    expect(html).not.toContain("Created ");
    expect(html).not.toContain("likely file");
  });

  it("leaves no hover title on a plain card at all", () => {
    const html = card();

    expect(html).not.toContain("title=");
  });

  it("still shows the title and no invented fact under it", () => {
    const html = card();

    expect(html).toContain("Add a settings rail tab");
    expect(html).not.toContain("$0.00");
  });
});

describe("what the card still says", () => {
  it("keeps a blocked ticket's reason line", () => {
    const needsHuman = card({
      state: "blocked",
      blocker_kind: "needs_human",
      blocker_reason: "The token gate rejects the new endpoint",
    });
    const question = card({
      state: "blocked",
      blocker_kind: "decision",
      blocker_reason: "Which theme should ship?",
    });

    expect(needsHuman).toContain("Needs you:");
    expect(needsHuman).toContain("The token gate rejects the new endpoint");
    expect(question).toContain("Question:");
    expect(question).toContain("Which theme should ship?");
  });

  it("keeps a proposed ticket's draft line", () => {
    const html = card({ state: "proposed" });

    expect(html).toContain("Draft · needs confirming");
  });

  it("keeps the review and in-progress run lines", () => {
    expect(card({ state: "review" }, live())).toContain("Running pnpm check");
    expect(card({ state: "in_progress" }, live())).toContain("Running pnpm check");
  });
});
