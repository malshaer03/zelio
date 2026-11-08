// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
    cost: 0.3,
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

function firstRunBlock(html: string): string {
  return html.split('data-run-block=""')[1]?.split('data-run-block=""')[0] ?? "";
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
  runs,
  storedRun,
  rail = "comments",
  changes,
  openWorkflows,
  profiles,
}: {
  ticketPatch?: Partial<Ticket>;
  comments?: Comment[];
  currentRun?: RunStatus;
  runs?: RunStatus[];
  storedRun?: AgentRunRecord | null;
  rail?: "comments" | "activity" | "spec" | "settings";
  changes?: DiffSummary | null;
  openWorkflows?: () => void;
  profiles?: AgentProfile[];
} = {}) {
  return renderToStaticMarkup(
    createElement(TicketPanel, {
      ticket: ticket(ticketPatch),
      comments,
      run: currentRun,
      runs,
      runRecord: storedRun,
      diff: changes,
      profiles,
      onClose: () => undefined,
      initialRail: rail,
      onOpenWorkflows: openWorkflows,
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

  it("links the pull request stored on the ticket, without a system comment", () => {
    const url = "https://github.com/malshaer03/zelio-cloud/pull/3";
    const html = panel({ ticketPatch: { pr_url: url } });

    expect(html).toContain(`href="${url}"`);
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
    const html = panel({ rail: "activity" });
    expect(html).toContain("No active run.");
    expect(html).not.toContain("data-run-agent");
  });

  it("gives an adopted status no block when this process watched no run", () => {
    // A restart can adopt a stored status for the card, but it never saw that
    // run's tool calls, so the Activity rail must not invent a block for it.
    const html = panel({
      rail: "activity",
      currentRun: run({ phase: "stalled" }),
      runs: [],
    });

    expect(html).toContain("No active run.");
    expect(html).not.toContain("data-run-agent");
  });

  it("keeps each run as its own agent-headed block, oldest first", () => {
    const developer = run({
      runId: "run-developer",
      profile: "developer",
      phase: "done",
      label: "Run finished",
      endedAt: Date.now(),
      actions: [
        {
          id: "action-dev",
          tool: "bash",
          name: "Bash",
          detail: "pnpm test",
          label: "Running pnpm test",
          state: "done",
          startedAt: 1_000,
          endedAt: 9_000,
        },
      ],
    });
    const reviewer = run({
      runId: "run-reviewer",
      profile: "reviewer",
      phase: "running",
      label: "Reading src/web/App.tsx",
      actions: [
        {
          id: "action-review",
          tool: "read",
          name: "Read",
          detail: "src/web/App.tsx",
          label: "Reading src/web/App.tsx",
          state: "running",
          startedAt: 10_000,
        },
      ],
    });

    const html = panel({ rail: "activity", runs: [developer, reviewer], currentRun: reviewer });
    const [first = "", second = ""] = html.split('data-run-block=""').slice(1);

    expect(html.indexOf(">developer<")).toBeLessThan(html.indexOf(">reviewer<"));
    expect(first).toContain('data-run-agent="developer"');
    expect(first).toContain("pnpm test");
    expect(first).not.toContain("src/web/App.tsx");
    expect(second).toContain('data-run-agent="reviewer"');
    expect(second).toContain("src/web/App.tsx");
    expect(second).not.toContain("pnpm test");
  });

  it("keeps the finished block intact while the live one updates below it", () => {
    const developer = run({
      runId: "run-developer",
      profile: "developer",
      phase: "done",
      label: "Run finished",
      endedAt: Date.now(),
      actions: [
        {
          id: "action-dev",
          tool: "bash",
          name: "Bash",
          detail: "pnpm test",
          label: "Running pnpm test",
          state: "done",
          startedAt: 1_000,
          endedAt: 9_000,
        },
      ],
    });
    const first = panel({
      rail: "activity",
      runs: [developer, run({ runId: "run-review", profile: "reviewer" })],
    });
    const second = panel({
      rail: "activity",
      runs: [
        developer,
        run({
          runId: "run-review",
          profile: "reviewer",
          label: "Thinking",
          actions: [
            {
              id: "action-review",
              tool: "read",
              name: "Read",
              detail: "src/web/App.tsx",
              label: "Reading src/web/App.tsx",
              state: "done",
              startedAt: 10_000,
              endedAt: 11_000,
            },
          ],
        }),
      ],
    });

    expect(firstRunBlock(second)).toBe(firstRunBlock(first));
    expect(firstRunBlock(second)).toContain('data-run-agent="developer"');
    expect(second.split('data-run-block=""')[2]).toContain("Thinking");
  });

  it("shows what the stored run cost beside its state and timing", () => {
    const html = panel({ storedRun: runRecord() });

    expect(html).toContain('data-ticket-cost=""');
    expect(html).toContain("$0.30");
    expect(html).toContain("completed");
  });

  it("says cost was not reported rather than showing $0.00", () => {
    const html = panel({
      storedRun: runRecord({ cost: null }),
    });

    expect(html).toContain("Cost not reported");
    expect(html).not.toContain("$0.00");
  });

  it("shows the live run's cost while it goes, not the stale stored row", () => {
    const html = panel({
      currentRun: run({ tokens: { input: 2_000, output: 50, cost: 0.5 } }),
      storedRun: runRecord({ cost: 0.3 }),
    });

    expect(html).toContain("$0.50");
    expect(html).toContain('data-cost-live="true"');
    expect(html).not.toContain("$0.30");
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

const preview = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label^="Diff preview for"]');

const rowFor = (path: string) => {
  const row = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes(path),
  );
  if (!row) throw new Error(`no file row for ${path}`);
  return row;
};

// React derives onMouseEnter/onMouseLeave from mouseover/mouseout plus the
// relatedTarget, so one event is enough to cross from one node to the other.
const move = (type: "mouseover" | "mouseout", target: Element, related: Element | null) => {
  act(() => {
    target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget: related }),
    );
  });
};
const enter = (target: Element, related: Element | null = null) =>
  move("mouseover", target, related);
const leave = (target: Element, related: Element | null = null) =>
  move("mouseout", target, related);

const tick = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

describe("a manager suggestion in the timeline", () => {
  it("points at the workflow instead of pretending to apply it", () => {
    const html = panel({
      rail: "activity",
      comments: [
        comment({
          id: "s1",
          type: "system",
          author: "manager",
          text: "Workflow suggestion for In Progress\n\nRun fmt once.",
        }),
      ],
      openWorkflows: () => undefined,
    });

    expect(html).toContain("View in Workflows");
    expect(html).not.toContain("Apply notes");
  });

  it("hides the shortcut when the panel has nowhere to navigate", () => {
    const html = panel({
      rail: "activity",
      comments: [
        comment({
          id: "s1",
          type: "system",
          author: "manager",
          text: "Workflow suggestion for In Progress\n\nRun fmt once.",
        }),
      ],
    });

    expect(html).not.toContain("View in Workflows");
  });
});

describe("the Changes card diff preview", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root.render(
        createElement(TicketPanel, {
          ticket: ticket(),
          comments: [],
          diff,
          onClose: () => undefined,
        }),
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("opens on hover and hides only after the grace period", () => {
    const row = rowFor("src/web/App.tsx");

    enter(row);
    expect(preview()?.getAttribute("aria-label")).toBe("Diff preview for src/web/App.tsx");

    leave(row);
    tick(250);
    expect(preview()).not.toBeNull();

    tick(200);
    expect(preview()).toBeNull();
  });

  it("stays open when the pointer moves from the row into the preview", () => {
    const row = rowFor("src/web/App.tsx");

    enter(row);
    const popover = preview();
    expect(popover).not.toBeNull();

    leave(row, popover);
    tick(600);
    expect(preview()).not.toBeNull();

    leave(popover!);
    tick(250);
    expect(preview()).not.toBeNull();
    tick(200);
    expect(preview()).toBeNull();
  });

  it("cancels a pending hide when the pointer re-enters the row", () => {
    const row = rowFor("src/web/App.tsx");

    enter(row);
    leave(row);
    tick(200);
    enter(row);
    tick(600);

    expect(preview()).not.toBeNull();
  });

  it("closes at once on panel scroll or resize but not on scroll inside the preview", () => {
    const row = rowFor("src/web/App.tsx");

    enter(row);
    const popover = preview()!;
    act(() => {
      popover
        .querySelector(".overflow-auto")!
        .dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(preview()).not.toBeNull();

    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(preview()).toBeNull();

    enter(row);
    expect(preview()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(preview()).toBeNull();
  });

  it("clears a pending hide timer on unmount", () => {
    const row = rowFor("src/web/App.tsx");

    enter(row);
    leave(row);
    expect(vi.getTimerCount()).toBe(1);

    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);

    // afterEach unmounts again, so give it a live root.
    root = createRoot(container);
  });
});

describe("the effort a run will spend", () => {
  it("shows the level the planner chose, marked as its call", () => {
    const html = panel({ ticketPatch: { thinking: "high" } });

    expect(html).toContain("Effort");
    expect(html).toContain("high");
    expect(html).toContain("chosen by the planner");
  });

  it("falls back to the assigned profile's level when the card carries none", () => {
    const html = panel({ profiles: [profile("developer", "medium")] });

    expect(html).toContain("Effort");
    expect(html).toContain("medium");
    expect(html).not.toContain("chosen by the planner");
  });

  it("shows no effort row when neither the card nor a profile says", () => {
    expect(panel()).not.toContain("Effort");
  });
});
