import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { RunStatus, Ticket } from "../src/web/lib/api.js";
import { TicketPanel, type TicketTab } from "../src/web/components/ticket-panel.js";

function ticket(patch: Partial<Ticket> = {}): Ticket {
  return {
    id: "T-1",
    title: "Show a ticket beside the board",
    goal: "Open a ticket without covering the board.",
    out_of_scope: "Editing the spec from this panel.",
    acceptance: "The ticket renders in the right-hand panel.",
    likely_files: ["src/web/App.tsx"],
    state: "review",
    profile: "developer",
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    confirmed_at: new Date().toISOString(),
    ...patch,
  };
}

function run(patch: Partial<RunStatus> = {}): RunStatus {
  return {
    ticketId: "T-1",
    runId: "run-1",
    label: "Reading src/server/app.ts",
    tool: "read",
    startedAt: Date.now(),
    phase: "running",
    ...patch,
  };
}

const panel = (ticketPatch: Partial<Ticket> = {}, currentRun?: RunStatus, initialTab?: TicketTab) =>
  renderToStaticMarkup(
    createElement(TicketPanel, {
      ticket: ticket(ticketPatch),
      comments: [],
      run: currentRun,
      onClose: () => undefined,
      initialTab,
    }),
  );

describe("the ticket panel", () => {
  it("docks beside the board instead of covering it", () => {
    const html = panel();

    expect(html).toContain("data-ticket-panel");
    expect(html).toContain('aria-labelledby="ticket-panel-title"');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('aria-modal="true"');
    expect(html).not.toContain("fixed inset-0");
  });

  it("gives the drawer the design's four tabs", () => {
    const html = panel();

    expect(html).toContain('role="tablist"');
    for (const label of ["Overview", "Activity", "Changes", "Specs"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain("Agent summary");
    expect(html).toContain("File changes");
  });

  it("carries the ticket's state and spec in one place", () => {
    const html = panel({ state: "blocked" }, undefined, "specs");

    expect(html).toContain('data-state="blocked"');
    expect(html).toContain("Show a ticket beside the board");
    expect(html).toContain('data-ticket-field="Goal"');
  });

  it("shows the run as the planner's trace, not a terminal tail", () => {
    const html = panel(
      { state: "in_progress" },
      run({ tail: ["$ pnpm test", "PASS"] }),
      "activity",
    );

    expect(html).toContain("Reading src/server/app.ts");
    expect(html).toContain("data-run-trace");
    // The terminal was the old surface; output is evidence, not the thing itself.
    expect(html).not.toContain("$ pnpm test");
    expect(html).not.toContain("<pre");
  });

  it("keeps a failed run's own words without dressing them up as live work", () => {
    const html = panel(
      { state: "in_progress" },
      run({
        label: "No status reported",
        phase: "failed",
        error: "the agent finished without reporting a status",
      }),
      "activity",
    );

    expect(html).toContain("No status reported");
    expect(html).toContain("data-run-error");
    expect(html).toContain("the agent finished without reporting a status");
    expect(html).not.toContain("shimmer-text");
  });

  it("says there is no run rather than leaving an empty trace", () => {
    expect(panel({}, undefined, "activity")).toContain("No active run.");
  });

  it("shows the reviewer looking without moving the card", () => {
    const html = panel({ state: "review" }, run({ profile: "reviewer" }), "activity");
    expect(html).toContain("The reviewer is taking a look.");
  });

  it("offers one comment field, not a toolbar", () => {
    const html = renderToStaticMarkup(
      createElement(TicketPanel, {
        ticket: ticket(),
        comments: [],
        profiles: [
          {
            name: "developer",
            model: "",
            harness: "",
            thinking: "low",
            touchesRepo: true,
            extraPrompt: "",
          },
          {
            name: "reviewer",
            model: "",
            harness: "",
            thinking: "high",
            touchesRepo: false,
            extraPrompt: "",
          },
        ],
        onComment: async () => ({
          id: "c1",
          ticket_id: "T-1",
          type: "comment" as const,
          text: "",
          author: "user",
          blocker_kind: null,
          created_at: new Date().toISOString(),
        }),
        onClose: () => undefined,
        initialTab: "activity",
      }),
    );

    expect(html).toContain("Write a comment");
    expect(html).toContain("@ to mention an agent");
    expect(html).toContain("Send");
  });
});
