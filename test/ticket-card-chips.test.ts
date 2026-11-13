import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TicketCard } from "../src/web/components/ticket-card.js";
import type { AgentRunRecord, RunStatus, State, Ticket } from "../src/web/lib/api.js";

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

function storedRun(state: AgentRunRecord["state"] = "completed"): AgentRunRecord {
  return {
    id: "run-1",
    ticket_id: "T-1",
    attempt: 1,
    state,
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: "2026-01-01T00:01:00.000Z",
    exit_code: 0,
    git_status: "clean",
    git_diff: null,
    error: null,
    input_tokens: 100,
    output_tokens: 50,
    cost: 0.06,
  };
}

function card(
  patch: Partial<Ticket> = {},
  run?: RunStatus,
  metadata: { runRecord?: AgentRunRecord | null; runCost?: number } = {},
): string {
  return renderToStaticMarkup(
    createElement(TicketCard, { ticket: ticket(patch), run, ...metadata }),
  );
}

function edged(patch: Partial<Ticket>, statusEdge?: boolean): string {
  return renderToStaticMarkup(createElement(TicketCard, { ticket: ticket(patch), statusEdge }));
}

describe("the ticket card brief", () => {
  it("shows the PR, latest run, profile, recorded branch, and aggregate cost in the reference structure", () => {
    const html = card(
      {
        pr_url: "https://github.com/example/repo/pull/122",
        branch: "fix/stop-mobile-zoom",
      },
      live({ phase: "done" }),
      { runRecord: storedRun(), runCost: 0.06 },
    );

    expect(html).toContain('data-ticket-pr="122"');
    expect(html).toContain("PR #122");
    expect(html).not.toContain('data-run-status="done"');
    expect(html).not.toContain("Run complete");
    expect(html).toContain('data-ticket-assignee="developer"');
    expect(html).toContain("developer</span>");
    expect(html).toContain('data-ticket-branch="fix/stop-mobile-zoom"');
    expect(html).toContain("fix/stop-mobile-zoom");
    expect(html).not.toContain("zelio/T-1");
    expect(html).toContain('data-ticket-cost="0.06"');
    expect(html).toContain("$0.06");
  });

  it("shows the ticket details and footer in reference order", () => {
    const html = card({
      comment_count: 3,
      thinking: "high",
      pr_url: "https://github.com/example/repo/pull/42",
    });
    expect(html.indexOf("T-1")).toBeLessThan(html.indexOf("Add a settings rail tab"));
    expect(html).not.toContain("data-ticket-status");
    expect(html).not.toContain("In review");
    expect(html).toContain('data-thinking-level="high"');
    expect(html.indexOf('data-thinking-level="high"')).toBeLessThan(
      html.indexOf("Add a settings rail tab"),
    );
    expect(html).toContain("high</span>");
    expect(html).toContain("Updated ");
    expect(html).toContain("PR #42");
    expect(html).toContain('aria-label="3 comments"');
  });

  it("shows only metadata with a source value and does not invent a date or zero cost", () => {
    const html = card();

    expect(html).toContain('data-ticket-assignee="developer"');
    expect(html).not.toContain("PR #");
    expect(html).not.toContain("Nov 7");
    expect(html).not.toContain("data-ticket-branch");
    expect(html).not.toContain("zelio/T-1");
    expect(html).not.toContain("data-run-status");
    expect(html).not.toContain("data-ticket-cost");
    expect(html).not.toContain("$0.00");
  });

  it("prints the recorded branch beside an existing PR and a stored run", () => {
    const html = card(
      {
        state: "done",
        profile: null,
        pr_url: "https://ghe.example.com/org/repo/pull/9",
        branch: "docs/ticket-render",
      },
      undefined,
      { runRecord: storedRun(), runCost: 0.42 },
    );

    expect(html).toContain("PR #9");
    expect(html).not.toContain('data-run-status="done"');
    expect(html).toContain('data-ticket-branch="docs/ticket-render"');
    expect(html).not.toContain("zelio/T-1");
    expect(html).toContain('data-ticket-cost="0.42"');
    expect(html).not.toContain("data-ticket-assignee");
    expect(html).not.toContain("Cost not reported");
  });

  it("shows no branch chip for a ticket with a run but no recorded branch", () => {
    const html = card({ pr_url: "https://github.com/example/repo/pull/7" }, live(), {
      runRecord: storedRun(),
    });

    expect(html).not.toContain("data-ticket-branch");
    expect(html).not.toContain("zelio/T-1");
  });

  it("uses live run cost when the aggregate snapshot has not reported one yet", () => {
    const html = card(
      { state: "in_progress" },
      live({ tokens: { input: 10, output: 2, cost: 0.08 } }),
      { runCost: 0 },
    );

    expect(html).toContain('data-ticket-cost="0.08"');
    expect(html).toContain("$0.08");
    expect(html).toContain("Running pnpm check");
  });

  it("shows the latest run's model in its chip, and no chip when the run has none", () => {
    const html = card({}, undefined, {
      runRecord: { ...storedRun(), model: "gpt-6-astra" },
    });
    expect(html).toContain('data-ticket-model="gpt-6-astra"');
    expect(html).toContain("gpt-6-astra</span>");

    for (const model of [null, "", "   "]) {
      const bare = card({}, undefined, { runRecord: { ...storedRun(), model } });
      expect(bare).not.toContain("data-ticket-model");
    }
    expect(card({}, undefined, { runRecord: storedRun() })).not.toContain("data-ticket-model");
  });
});

describe("the mobile status edge", () => {
  it("takes each column's accent from data-column when the mobile list opts in", () => {
    const columns: [State, string][] = [
      ["todo", "todo"],
      ["in_progress", "in_progress"],
      ["blocked", "blocked"],
      ["review", "review"],
      ["done", "done"],
    ];
    for (const [state, column] of columns) {
      const html = edged({ state }, true);
      expect(html).toContain("ticket-status-edge");
      expect(html).toContain(`data-column="${column}"`);
    }
  });

  it("keeps a draft dashed and still puts its status edge on the left", () => {
    const html = edged({ state: "proposed" }, true);

    expect(html).toContain("card-draft");
    expect(html).toContain("ticket-status-edge");
    expect(html).toContain('data-column="todo"');
  });

  it("gives a cancelled ticket the neutral edge without a column, and still renders", () => {
    const html = edged({ state: "cancelled" }, true);

    expect(html).toContain("ticket-status-edge");
    expect(html).not.toContain("data-column");
    expect(html).toContain("Add a settings rail tab");
  });

  it("adds no edge or column to a card outside the mobile list", () => {
    for (const state of ["todo", "blocked", "done", "cancelled"] as const) {
      const html = edged({ state });
      expect(html).not.toContain("ticket-status-edge");
      expect(html).not.toContain("data-column");
    }
  });
});

describe("what the card still says", () => {
  it("omits the run-status chip for live and stored phases", () => {
    for (const phase of ["running", "failed", "cancelled", "stalled"] as const) {
      expect(card({}, live({ phase }))).not.toContain("data-run-status");
    }
    for (const state of ["failed", "cancelled", "stalled", "completed"] as const) {
      expect(card({}, undefined, { runRecord: storedRun(state) })).not.toContain("data-run-status");
    }
  });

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

  it("keeps failed and stalled in-progress activity and phase", () => {
    for (const phase of ["failed", "stalled"] as const) {
      const html = card({ state: "in_progress" }, live({ phase, label: `Run ${phase}` }));
      expect(html).toContain(`data-run-phase="${phase}"`);
      expect(html).toContain(`Run ${phase}`);
      expect(html).not.toContain("data-run-status");
    }
  });

  it("keeps the review and in-progress run lines", () => {
    expect(card({ state: "review" }, live())).toContain("Running pnpm check");
    expect(card({ state: "in_progress" }, live())).toContain("Running pnpm check");
  });
});
