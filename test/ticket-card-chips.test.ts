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

/** Every opening tag in the markup, so a check can be about attributes. */
function tags(html: string): string[] {
  return html.match(/<[^>]+>/g) ?? [];
}

/** A square icon chip: the row of bordered `size-8` boxes this card dropped. */
function iconSquares(html: string): string[] {
  return tags(html).filter((tag) => /\bsize-8\b/.test(tag) && /\bborder\b/.test(tag));
}

describe("a card without its chip row", () => {
  it("draws no chip and no bordered icon square under the title", () => {
    const html = card();

    expect(html).toContain("Add a settings rail tab");
    expect(html).not.toContain("data-chip");
    expect(iconSquares(html)).toEqual([]);
  });

  it("draws no squares on a card that is running or done either", () => {
    expect(iconSquares(card({ state: "in_progress" }, live()))).toEqual([]);
    expect(
      iconSquares(card({ state: "done" }, live({ phase: "done", endedAt: Date.now() }))),
    ).toEqual([]);
    expect(
      iconSquares(card({ state: "blocked", blocker_reason: "The token gate rejects it" })),
    ).toEqual([]);
  });

  it("never says how a run was measured, because it no longer measures one", () => {
    for (const html of [
      card(),
      card({ state: "done" }, live({ phase: "done", endedAt: Date.now() })),
      card({ state: "in_progress" }, live({ label: "Running pnpm check" })),
    ]) {
      expect(html).not.toContain("No run yet");
      expect(html).not.toContain("Tokens not reported");
      expect(html).not.toContain("duration unknown");
      expect(html).not.toContain("12.3k in");
    }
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
  });

  it("shows the finished numbers once the stored row catches up", () => {
    const finished = live({ phase: "done", endedAt: startedAt + 84_000 });

    expect(runFacts(finished, record(), startedAt + 120_000)).toEqual({
      duration: "1m 24s",
      tokens: "12.3k in · 410 out",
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
  });

  it("falls back to the status when no stored row has arrived yet", () => {
    const finished = live({ phase: "done", endedAt: startedAt + 5000 });

    expect(runFacts(finished, undefined, startedAt + 9000).duration).toBe("5s");
  });
});
