import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  AgentProfile,
  AgentRunRecord,
  Comment,
  DiffSummary,
  RunStatus,
  Ticket,
} from "../src/web/lib/api.js";
import { TicketPanel, DangerZone } from "../src/web/components/ticket-panel.js";

function ticket(patch: Partial<Ticket> = {}): Ticket {
  return {
    id: "T-1",
    title: "Show a ticket beside the board",
    goal: "Open a ticket without covering the board.",
    out_of_scope: "Editing the spec from this panel.",
    acceptance: "The ticket renders in the right-hand panel.",
    likely_files: ["src/web/App.tsx"],
    attachments: [],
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

function runRecord(patch: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return {
    id: "run-1",
    ticket_id: "T-1",
    attempt: 1,
    state: "completed",
    started_at: new Date().toISOString(),
    ended_at: new Date().toISOString(),
    exit_code: 0,
    git_status: "",
    git_diff: null,
    error: null,
    input_tokens: 120,
    output_tokens: 30,
    ...patch,
  };
}

function comment(patch: Partial<Comment> = {}): Comment {
  return {
    id: "c1",
    ticket_id: "T-1",
    type: "comment",
    text: "Looks good to me.",
    author: "user",
    blocker_kind: null,
    created_at: new Date().toISOString(),
    ...patch,
  };
}

const profile = (name: string, thinking: AgentProfile["thinking"]): AgentProfile => ({
  name,
  model: "",
  harness: "",
  thinking,
  touchesRepo: name !== "reviewer",
  extraPrompt: "",
});

const diff: DiffSummary = {
  files: [
    {
      path: "src/web/components/ticket-panel.tsx",
      additions: 12,
      deletions: 4,
      patch: "@@ -1,2 +1,2 @@\n-old\n+new\n context",
    },
    {
      path: "src/web/App.tsx",
      additions: 2,
      deletions: 0,
      patch: "@@ -1 +1,3 @@\n+one\n+two\n context",
    },
  ],
  additions: 14,
  deletions: 4,
};

function panel({
  ticketPatch = {},
  comments = [],
  currentRun,
  storedRun,
  rail = "comments",
  changes,
}: {
  ticketPatch?: Partial<Ticket>;
  comments?: Comment[];
  currentRun?: RunStatus;
  storedRun?: AgentRunRecord | null;
  rail?: "comments" | "activity" | "spec" | "settings";
  changes?: DiffSummary | null;
} = {}) {
  return renderToStaticMarkup(
    createElement(TicketPanel, {
      ticket: ticket(ticketPatch),
      comments,
      run: currentRun,
      runRecord: storedRun,
      diff: changes,
      onClose: () => undefined,
      initialRail: rail,
    }),
  );
}

describe("the ticket surface", () => {
  it("is a page with a breadcrumb, not a narrow drawer", () => {
    const html = panel();

    expect(html).toContain("data-ticket-panel");
    expect(html).toContain('aria-labelledby="ticket-panel-title"');
    expect(html).toContain("Show a ticket beside the board");
    expect(html).toContain("Board");
    expect(html).toContain("zelio/T-1");
    expect(html).toContain("Changes");
    expect(html).not.toContain('role="tablist"');
  });

  it("keeps comments and activity in separate rail streams", () => {
    const comments = [
      comment({ text: "Looks good to me." }),
      comment({
        id: "c2",
        type: "system",
        author: "git",
        text: "Committed 92762c6 feat: update the panel",
      }),
    ];

    const conversation = panel({ comments, rail: "comments" });
    expect(conversation).toContain("Looks good to me.");
    expect(conversation).not.toContain("Committed 92762c6");
    expect(conversation).toContain("Comments");

    const activity = panel({ comments, rail: "activity" });
    expect(activity).toContain("Committed 92762c6");
    expect(activity).not.toContain("Looks good to me.");
    expect(activity).toContain("Activity");
  });

  it("shows the spec in its own rail without the overview chrome", () => {
    const html = panel({ rail: "spec" });

    expect(html).toContain("Spec");
    for (const label of ["Goal", "Out of scope", "Acceptance", "Likely files"]) {
      expect(html).toContain(`data-ticket-field="${label}"`);
    }
    // The overview owns status and assignee; the spec rail does not repeat them.
    expect(html).not.toContain('data-ticket-field="Status"');
  });

  it("puts a fourth rail tab after the spec, headed Settings", () => {
    const html = panel({ rail: "settings" });

    const spec = html.indexOf('aria-label="Spec"');
    const settings = html.indexOf('aria-label="Settings"');
    expect(spec).toBeGreaterThan(-1);
    expect(settings).toBeGreaterThan(spec);
    expect(html).toContain("Settings");
    expect(html).toContain("data-ticket-danger-zone");
  });

  it("keeps the danger zone to one delete button until it is confirmed", () => {
    const html = panel({ rail: "settings" });
    const zone = html.slice(html.indexOf("data-ticket-danger-zone"));

    expect(zone).toContain("Danger zone");
    expect(zone).toContain("Delete ticket");
    // One button and no other setting: the danger zone holds nothing else.
    expect(zone.match(/<button/g) ?? []).toHaveLength(1);
    expect(zone).not.toContain("Cancel");
  });

  it("names the ticket in the confirm state and offers a way back", () => {
    const html = renderToStaticMarkup(
      createElement(DangerZone, { ticketId: "T-19f1e9fc", initialConfirm: true }),
    );

    expect(html).toContain("Delete");
    expect(html).toContain("T-19f1e9fc");
    expect(html).toContain("data-delete-confirm");
    expect(html).toContain("Cancel");
    expect(html).not.toContain("Delete ticket");
  });

  it("shows the actual diff as an edited-files card", () => {
    const html = panel({ changes: diff });

    expect(html).toContain("Edited 2 files");
    expect(html).toContain("+14");
    expect(html).toContain("−4");
    expect(html).toContain("src/web/components/ticket-panel.tsx");
    expect(html).toContain("src/web/App.tsx");
  });

  it("falls back to the predicted files when there is no diff yet", () => {
    const html = panel({ changes: null });
    expect(html).toContain("The diff appears when a run settles.");
    expect(html).toContain("src/web/App.tsx");
  });

  it("shows the reviewer looking without moving the card", () => {
    const html = panel({
      currentRun: run({ profile: "reviewer" }),
      rail: "comments",
    });
    expect(html).toContain("The reviewer is taking a look.");
  });

  it("shows the run trace in activity, without the terminal tail", () => {
    const html = panel({
      ticketPatch: { state: "in_progress" },
      currentRun: run({ tail: ["$ pnpm test", "PASS"] }),
      rail: "activity",
    });

    expect(html).toContain("Reading src/server/app.ts");
    expect(html).toContain("data-run-trace");
    expect(html).not.toContain("$ pnpm test");
    expect(html).not.toContain("<pre");
  });

  it("keeps a failed run's own words", () => {
    const html = panel({
      ticketPatch: { state: "in_progress" },
      currentRun: run({
        label: "No status reported",
        phase: "failed",
        error: "the agent finished without reporting a status",
      }),
      rail: "activity",
    });

    expect(html).toContain("No status reported");
    expect(html).toContain("data-run-error");
    expect(html).toContain("the agent finished without reporting a status");
    expect(html).not.toContain("shimmer-text");
  });

  it("says there is no run rather than leaving an empty trace", () => {
    expect(panel({ rail: "activity" })).toContain("No active run.");
  });

  it("shows what the stored run cost beside its state and timing", () => {
    const html = panel({ storedRun: runRecord() });

    expect(html).toContain('data-ticket-tokens=""');
    expect(html).toContain("120 in · 30 out");
    expect(html).toContain("completed");
  });

  it("shows a dash, not zero, when the run reported no tokens", () => {
    const html = panel({
      storedRun: runRecord({ input_tokens: null, output_tokens: null }),
    });

    expect(html).toContain("— in · — out");
    expect(html).not.toContain("0 in · 0 out");
  });

  it("offers one comment field in the comments rail", () => {
    const html = renderToStaticMarkup(
      createElement(TicketPanel, {
        ticket: ticket(),
        comments: [],
        profiles: [profile("developer", "low"), profile("reviewer", "high")],
        onComment: async () => comment({ text: "" }),
        onClose: () => undefined,
        initialRail: "comments",
      }),
    );

    expect(html).toContain("Write a comment");
    expect(html).toContain("@developer or @reviewer to mention");
    expect(html).toContain("Send");
  });
});
