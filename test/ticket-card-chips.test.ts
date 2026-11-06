import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TicketCard, runFacts } from "../src/web/components/ticket-card.js";
import type { AgentRunRecord, RunStatus, State, Ticket } from "../src/web/lib/api.js";

function ticket(patch: Partial<Ticket> = {}): Ticket {
  return {
    id: "T-1",
    title: "Add a settings rail tab",
    goal: "Read a card without opening it.",
    out_of_scope: "Changing the ticket panel.",
    acceptance: "The chips say who, how long and how much.",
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

function record(patch: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return {
    id: "run-1",
    ticket_id: "T-1",
    attempt: 1,
    state: "completed",
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: "2026-01-01T00:01:24.000Z",
    exit_code: 0,
    git_status: "",
    git_diff: null,
    error: null,
    input_tokens: 12_345,
    output_tokens: 410,
    cost: null,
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

function card(
  patch: Partial<Ticket> = {},
  run?: RunStatus,
  runRecord?: AgentRunRecord | null,
  runCost?: number | null,
): string {
  return renderToStaticMarkup(
    createElement(TicketCard, { ticket: ticket(patch), run, runRecord, runCost }),
  );
}

/** The hover text of one chip, so the assertion is about what the hover says. */
function chipTitle(html: string, chip: string): string | undefined {
  return html.match(new RegExp(`<span title="([^"]*)" data-chip="${chip}"`))?.[1];
}

describe("the card's chips", () => {
  it("names the assignee and says when there is none", () => {
    expect(chipTitle(card({ profile: "developer" }), "assignee")).toBe("developer");
    expect(chipTitle(card({ profile: null }), "assignee")).toBe("Unassigned");
  });

  it("shows the latest stored run's duration and the ticket's summed cost", () => {
    const html = card({ state: "done" }, undefined, record(), 0.42);

    expect(chipTitle(html, "timer")).toBe("1m 24s");
    expect(chipTitle(html, "cost")).toBe("$0.42");
  });

  it("sums a ticket's runs into one dollar chip", () => {
    // The two runs cost 0.30 and 0.12; the chip reads the total, not the last.
    const html = card({ state: "done" }, undefined, record({ cost: 0.12 }), 0.3 + 0.12);

    expect(chipTitle(html, "cost")).toBe("$0.42");
  });

  it("says cost was never reported rather than printing $0.00", () => {
    const html = card({ state: "done" }, undefined, record({ cost: null }), null);

    expect(chipTitle(html, "cost")).toBe("Cost not reported");
    expect(html).not.toContain("$0.00");
  });

  it("keeps the created-date chip and wraps the row in a narrow column", () => {
    const html = card();

    expect(html).toContain('data-chip="created"');
    expect(html).toMatch(/flex flex-wrap items-center gap-2/);
  });

  it("says no run yet instead of inventing a zero", () => {
    const html = card();

    expect(chipTitle(html, "timer")).toBe("No run yet");
    expect(chipTitle(html, "cost")).toBe("No run yet");
    expect(html).not.toContain("0s");
    expect(html).not.toContain("$0.00");
  });

  it("reads a run whose end was never stamped as an unknown duration", () => {
    const html = card(
      { state: "in_progress" },
      undefined,
      record({ state: "running", ended_at: null, input_tokens: null, output_tokens: null }),
    );

    expect(chipTitle(html, "timer")).toBe("duration unknown");
    expect(chipTitle(html, "cost")).toBe("Cost not reported");
  });

  it("says the harness reported no usage rather than zero tokens", () => {
    const html = card(
      { state: "done" },
      undefined,
      record({ input_tokens: null, output_tokens: null }),
    );

    // The token columns are still read (and still written); the card shows cost.
    expect(runFacts(undefined, record({ input_tokens: null, output_tokens: null })).tokens).toBe(
      "Tokens not reported",
    );
    expect(chipTitle(html, "cost")).toBe("Cost not reported");
  });
});

describe("a live run's chips", () => {
  const startedAt = Date.UTC(2026, 0, 1);

  it("counts a second a second off the process start", () => {
    const run = live({ startedAt });

    expect(runFacts(run, undefined, startedAt).duration).toBe("0s");
    expect(runFacts(run, undefined, startedAt + 1000).duration).toBe("1s");
    expect(runFacts(run, undefined, startedAt + 2000).duration).toBe("2s");
    expect(runFacts(run, undefined, startedAt + 84_000).duration).toBe("1m 24s");
  });

  it("does not answer for an attempt it did not store", () => {
    const run = live({ runId: "run-2", startedAt });

    // The stored row still belongs to the finished first attempt; showing its
    // tokens would claim the live attempt already cost that much.
    const facts = runFacts(run, record(), startedAt + 1000);
    expect(facts.duration).toBe("1s");
    expect(facts.tokens).toBe("Tokens not reported yet");
    expect(facts.cost).toBe("Cost not reported yet");
  });

  it("shows the finished numbers once the stored row catches up", () => {
    const finished = live({ phase: "done", endedAt: startedAt + 84_000 });

    expect(runFacts(finished, record({ cost: 0.3 }), startedAt + 120_000)).toEqual({
      duration: "1m 24s",
      tokens: "12.3k in · 410 out",
      cost: "$0.30",
    });
  });

  it("reads the status while the stored row is still the one read before it ended", () => {
    const finished = live({ phase: "done", endedAt: startedAt + 84_000 });
    const stale = record({
      state: "running",
      ended_at: null,
      input_tokens: null,
      output_tokens: null,
    });

    // No click and no reload happened, so the row has not caught up yet; the
    // timer must not fall back to "duration unknown" in that gap.
    expect(runFacts(finished, stale, startedAt + 90_000).duration).toBe("1m 24s");
  });

  it("does not claim the live run's tokens before the harness reports them", () => {
    const run = live({ startedAt });
    const stored = record({
      state: "running",
      ended_at: null,
      input_tokens: null,
      output_tokens: null,
    });

    expect(runFacts(run, stored, startedAt + 1000).tokens).toBe("Tokens not reported yet");
    expect(runFacts(run, stored, startedAt + 1000).cost).toBe("Cost not reported yet");
  });

  it("falls back to the status when no stored row has arrived yet", () => {
    const finished = live({ phase: "done", endedAt: startedAt + 5000 });

    expect(runFacts(finished, undefined, startedAt + 9000).duration).toBe("5s");
  });
});
