// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type {
  AgentProfile,
  AgentRunRecord,
  Comment,
  DiffSummary,
  PullRequestCheck,
  RunStatus,
  Ticket,
} from "../src/web/lib/api.js";
import { TicketPanel, TicketFields, DangerZone } from "../src/web/components/ticket-panel.js";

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
  rail,
  changes,
  profiles,
  canCreateIssue = false,
}: {
  ticketPatch?: Partial<Ticket>;
  comments?: Comment[];
  currentRun?: RunStatus;
  storedRun?: AgentRunRecord | null;
  rail?: "comments" | "activity" | "spec" | "settings";
  changes?: DiffSummary | null;
  profiles?: AgentProfile[];
  canCreateIssue?: boolean;
} = {}) {
  return renderToStaticMarkup(
    createElement(TicketPanel, {
      ticket: ticket(ticketPatch),
      comments,
      run: currentRun,
      runRecord: storedRun,
      diff: changes,
      profiles,
      onClose: () => undefined,
      initialActionsOpen: rail === "settings",
      canCreateIssue,
      onCreateIssue: canCreateIssue ? () => Promise.resolve({ url: "" }) : undefined,
    }),
  );
}

describe("the ticket surface", () => {
  it("shows intermediate agent replies as ordinary linked conversation comments", () => {
    const html = panel({
      comments: [
        comment({ id: "request-1", text: "@developer please inspect this" }),
        comment({
          id: "reply-1",
          author: "developer",
          text: "I am checking this now.",
          reply_to: "request-1",
          run_id: "run-1",
        }),
      ],
    });
    expect(html).toContain('id="comment-reply-1"');
    expect(html).toContain('data-comment-type="comment"');
    expect(html).toContain("I am checking this now.");
    expect(html).toContain('id="comment-request-1"');
    expect(html).toContain("Replying to request");
  });

  it("shows a done comment as a neutral report, not proof of completion", () => {
    const html = panel({
      ticketPatch: { state: "blocked" },
      comments: [comment({ type: "done", author: "agent", text: "Verification failed" })],
    });
    expect(html).toContain('data-comment-type="done"');
    expect(html).toContain("Agent report");
    expect(html).toContain("Verification failed");
    expect(html).not.toContain("border-success-line bg-success-soft text-success-ink");
  });

  it("shows the latest run's harness, not the setup default, and no PR when none exists", () => {
    const html = panel({ storedRun: runRecord({ harness: "codex", model: "" }) });
    expect(html).toContain('data-ticket-harness="codex"');
    expect(html).not.toContain("data-ticket-model");
    const unknown = panel({ storedRun: runRecord({ harness: "mystery", model: "m" }) });
    expect(unknown).toContain('data-ticket-harness="mystery"');
    expect(unknown).toContain('data-ticket-model="m"');
    const none = panel({
      profiles: [{ ...profile("developer", "high"), model: "gpt-test", harness: "codex" }],
    });
    expect(none).not.toContain("data-ticket-harness");
    expect(none).not.toContain("data-ticket-model");
    expect(html).not.toContain("Open pull request in details");
    expect(html).not.toContain("Open PR #");
  });
  it("organizes the overview around the ticket brief and real review data", () => {
    const html = panel({ ticketPatch: { pr_url: "https://github.com/example/repo/pull/42" } });
    expect(html).not.toContain('aria-label="Ticket sections"');
    expect(html).not.toContain('aria-label="Brief"');
    expect(html).toContain('aria-label="Acceptance criteria"');
    expect(html).not.toContain("🎯");
    expect(html).toContain("The ticket renders in the right-hand panel.");
    expect(html).not.toContain('aria-label="Properties"');
    expect(html).toContain("PR #42");
    expect(html).toContain("Details");
    expect(html).toContain("Updated");
    // The PR shows once, in Details, not again as a header chip.
    expect(html).toContain('aria-label="Open PR #42 in details"');
    expect(html).not.toContain('aria-label="Open PR #42"');
  });

  it("is a page with a breadcrumb, not a narrow drawer", () => {
    const html = panel();

    expect(html).toContain("data-ticket-panel");
    expect(html).toContain('aria-labelledby="ticket-panel-title"');
    expect(html).toContain("Show a ticket beside the board");
    expect(html).toContain("Agent tickets");
    expect(html).not.toContain("Files touched");
    expect(html).not.toContain('role="tablist"');
  });

  it("prints the recorded branch in the Branch fact", () => {
    const html = panel({ ticketPatch: { branch: "fix/stop-mobile-zoom" } });

    expect(html).toContain('data-ticket-branch="fix/stop-mobile-zoom"');
    expect(html).toContain("fix/stop-mobile-zoom");
    expect(html).not.toContain("zelio/T-1");
  });

  it("shows a dash in the Branch fact when the ticket has no recorded branch", () => {
    const html = panel();

    expect(html).not.toContain("data-ticket-branch");
    expect(html).not.toContain("zelio/T-1");
    expect(html).toContain(`Branch</dt>`);
    expect(html).toContain("—");
  });

  it("prints docs/ticket-render for T-122 without the zelio prefix", () => {
    const html = panel({
      ticketPatch: { id: "T-122", branch: "docs/ticket-render" },
    });

    expect(html).toContain('data-ticket-branch="docs/ticket-render"');
    expect(html).toContain("docs/ticket-render");
    expect(html).not.toContain("zelio/T-122");
  });

  it("links the pull request stored on the ticket, without a system comment", () => {
    const url = "https://github.com/malshaer03/zelio-cloud/pull/3";
    const html = panel({ ticketPatch: { pr_url: url } });

    expect(html).toContain(`href="${url}"`);
  });

  it("keeps conversation below the brief and puts activity under the right-hand properties", () => {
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
    expect(conversation).toContain("Committed 92762c6");
    expect(conversation).toContain('data-comment-type="system"');
    expect(conversation.indexOf('aria-label="Acceptance criteria"')).toBeLessThan(
      conversation.indexOf('aria-label="Comments"'),
    );
    const sidebarStart = conversation.indexOf('aria-label="Ticket properties"');
    const commentsStart = conversation.indexOf('aria-label="Comments"');
    const main = conversation.slice(commentsStart, sidebarStart);
    const sidebar = conversation.slice(sidebarStart);
    expect(main).toContain("Looks good to me.");
    expect(main).not.toContain("Committed 92762c6");
    expect(sidebar).toContain('aria-label="Activity"');
    expect(sidebar).toContain("Committed 92762c6");
    expect(sidebar).toContain("border-line bg-canvas text-ink-soft");
    expect(sidebar).not.toContain("Looks good to me.");
    expect(sidebar).not.toContain('aria-label="Related"');
    expect(sidebar.indexOf("data-ticket-branch")).toBeLessThan(
      sidebar.indexOf('aria-label="Activity"'),
    );
  });

  it("shows the spec in its own rail without the overview chrome", () => {
    const html = renderToStaticMarkup(createElement(TicketFields, { ticket: ticket() }));
    for (const label of ["Goal", "Out of scope", "Acceptance", "Likely files"]) {
      expect(html).toContain(`data-ticket-field="${label}"`);
    }
    // The overview owns status and assignee; the spec rail does not repeat them.
    expect(html).not.toContain('data-ticket-field="Status"');
  });

  it("puts delete in the ticket actions menu, not a settings tab", () => {
    const html = panel({ rail: "settings" });
    expect(html).toContain('aria-label="Ticket actions"');
    expect(html).not.toContain('aria-label="Settings"');
    expect(html).toContain("data-ticket-danger-zone");
  });

  it("keeps the danger zone to one delete button until it is confirmed", () => {
    const html = panel({ rail: "settings" });
    const start = html.indexOf("data-ticket-danger-zone");
    const zone = html.slice(start, html.indexOf("</section>", start));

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

  it("keeps file lists and code previews out of the overview, even with a diff", () => {
    const html = panel({ changes: diff });
    expect(html).not.toContain("Files touched");
    expect(html).not.toContain("Code changes preview");
    expect(html).not.toContain("Edited 2 files");
    expect(html).not.toContain("src/web/components/ticket-panel.tsx");
    expect(html).toContain('aria-label="View changed files"');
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

  it("says once that nothing has happened rather than leaving an empty trace", () => {
    const html = panel({ rail: "activity" });
    expect(html).toContain("No activity yet.");
    expect(html).not.toContain("No active run.");
    expect(html).not.toContain("data-system-activity");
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
      }),
    );

    expect(html).toContain("Write a comment");
    expect(html).toContain("@developer or @reviewer to mention");
    expect(html).toContain("Send");
  });
});

describe("manager comment actions in the activity rail", () => {
  const managerNote = (actions: Comment["actions"], patch: Partial<Comment> = {}) =>
    comment({
      id: "m1",
      type: "system",
      author: "manager",
      text: "Review found a flaky retry.",
      actions,
      ...patch,
    });
  const issue = { title: "Flaky retry", body: "The retry hides a race." };

  it("offers a copy button for the fix prompt", () => {
    const html = panel({
      rail: "activity",
      comments: [managerNote({ fixPrompt: "Fix the retry in src/run/retry.ts." })],
    });

    expect(html).toContain("Copy fix prompt");
  });

  it("offers Create GitHub issue only when the session may file issues", () => {
    const comments = [managerNote({ issue })];

    expect(panel({ rail: "activity", comments })).not.toContain("Create GitHub issue");
    const html = panel({ rail: "activity", comments, canCreateIssue: true });
    expect(html).toContain("Create GitHub issue");
    expect(html).not.toContain("Issue filed");
  });

  it("replaces the issue button with a link once the comment carries its URL", () => {
    const html = panel({
      rail: "activity",
      canCreateIssue: true,
      comments: [
        managerNote({
          issue: { ...issue, url: "https://github.com/malshaer03/zelio/issues/9" },
        }),
      ],
    });

    expect(html).toContain('href="https://github.com/malshaer03/zelio/issues/9"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain("Issue filed");
    expect(html).not.toContain("Create GitHub issue");
  });

  it("shows no action buttons on a plain system comment", () => {
    const html = panel({
      rail: "activity",
      canCreateIssue: true,
      comments: [
        comment({ id: "g1", type: "system", author: "git", text: "Committed the ticket changes" }),
      ],
    });

    expect(html).toContain("Committed the ticket changes");
    expect(html).not.toContain("View in Workflows");
    expect(html).not.toContain("Copy fix prompt");
    expect(html).not.toContain("Create GitHub issue");
    expect(html).not.toContain("Issue filed");
  });
});

describe("the reference ticket layout", () => {
  it("uses compact run rows, usage, and a placeholder approval without removed sections", () => {
    const html = panel({
      profiles: [{ ...profile("developer", "high"), model: "other", harness: "pi" }],
      storedRun: runRecord({ model: "gpt-test", harness: "codex" }),
    });
    expect(html).not.toContain('aria-label="Properties"');
    expect(html).toContain('data-ticket-model="gpt-test"');
    expect(html).toContain('data-ticket-harness="codex"');
    expect(html).toContain('data-ticket-thinking="high"');
    expect(html).toContain('aria-label="Details"');
    expect(html).not.toContain('aria-label="Discussion"');
    expect(html).not.toContain("data-workflow-section");
    expect(html).not.toContain("Approve");
    expect(html).not.toContain("data-move-to");
    expect(html).toContain("gpt-test");
    expect(html).toContain("codex");
    expect(html).not.toContain("Changes and ownership");
    expect(html).not.toContain("Request changes");
    expect(html).not.toContain("Next action");
  });

  it("does not infer a completed run or passed acceptance from a diff", () => {
    const html = panel({
      changes: diff,
      ticketPatch: { acceptance: "- [x] Recorded check\n- [ ] Still pending" },
    });
    expect(html).not.toContain("System · completed");
    expect(html).toContain('aria-label="Checked"');
    expect(html).toContain('aria-label="Unchecked"');
  });
});

describe("the checks on a Review pull request", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(props: Partial<Parameters<typeof TicketPanel>[0]>) {
    await act(async () => {
      root.render(
        createElement(TicketPanel, {
          ticket: ticket({ state: "review", pr_url: "https://github.com/example/repo/pull/42" }),
          comments: [],
          profiles: [],
          onClose: () => {},
          ...props,
        }),
      );
    });
  }

  it("lists each check and offers Fix only on the failing one, then starts that fix", async () => {
    const fixed: string[] = [];
    await render({
      onLoadChecks: async () =>
        [
          { name: "lint", state: "passing", link: null },
          { name: "unit", state: "failing", link: "https://ci.example/unit" },
          { name: "e2e", state: "pending", link: null },
        ] satisfies PullRequestCheck[],
      onFixCheck: async (name: string) => {
        fixed.push(name);
      },
    });

    const rows = [...container.querySelectorAll("[data-check-state]")];
    expect(rows.map((row) => row.getAttribute("data-check-state"))).toEqual([
      "passing",
      "failing",
      "pending",
    ]);
    expect(rows[1]?.textContent).toContain("unit");
    const fixButtons = container.querySelectorAll("button[aria-label^='Fix ']");
    expect(fixButtons).toHaveLength(1);
    expect(fixButtons[0]?.getAttribute("aria-label")).toBe("Fix unit");

    await act(async () => {
      (fixButtons[0] as HTMLButtonElement).click();
    });
    expect(fixed).toEqual(["unit"]);
  });

  it("says so and shows no Fix button when GitHub's checks cannot be read", async () => {
    await render({
      onLoadChecks: async () => {
        throw new Error("gh is not logged in");
      },
      onFixCheck: async () => {},
    });

    expect(container.textContent).toContain("GitHub checks could not be read");
    expect(container.textContent).toContain("gh is not logged in");
    expect(container.querySelectorAll("button[aria-label^='Fix ']")).toHaveLength(0);
  });

  it("waits for a run live on the Review card instead of reporting a GitHub failure", async () => {
    let reads = 0;
    const onLoadChecks = async () => {
      reads += 1;
      return [{ name: "unit", state: "failing", link: null }] satisfies PullRequestCheck[];
    };
    // A conflict repair or a reviewer run keeps the card in Review while it works.
    await render({ run: run({ label: "Resolving a merge conflict" }), onLoadChecks });

    expect(reads).toBe(0);
    expect(container.querySelector("[data-checks-waiting]")).not.toBeNull();
    expect(container.textContent).not.toContain("GitHub checks could not be read");
    expect(container.querySelectorAll("button[aria-label^='Fix ']")).toHaveLength(0);

    await render({ run: run({ phase: "done" }), onLoadChecks, onFixCheck: async () => {} });

    expect(reads).toBe(1);
    expect(container.querySelector("[data-checks-waiting]")).toBeNull();
    expect(container.querySelectorAll("button[aria-label^='Fix ']")).toHaveLength(1);
  });
});

describe("the worktree command in the ticket actions", () => {
  let container: HTMLDivElement;
  let root: Root;
  let copied: string[];

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    copied = [];
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(window.navigator, "clipboard");
  });

  async function render(props: Partial<Parameters<typeof TicketPanel>[0]>) {
    await act(async () => {
      root.render(
        createElement(TicketPanel, {
          ticket: ticket({ state: "in_progress", branch: "zelio/T-1" }),
          comments: [],
          profiles: [],
          onClose: () => {},
          initialActionsOpen: true,
          ...props,
        }),
      );
    });
  }

  /** Lets a click's async handler finish inside the act scope. */
  async function clickCopy() {
    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-worktree-copy]")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("sits in the actions menu before the danger zone and copies the server's cd", async () => {
    const asked: string[] = [];
    await render({
      onWorktree: async () => {
        asked.push("T-1");
        return {
          path: "/repo/.zelio/worktrees/T-1",
          branch: "zelio/T-1",
          command: "cd '/repo/.zelio/worktrees/T-1'",
        };
      },
    });

    const button = container.querySelector<HTMLButtonElement>("[data-worktree-copy]");
    const menu = container.querySelector('[role="dialog"][aria-label="Ticket actions"]');
    const danger = container.querySelector("[data-ticket-danger-zone]");
    expect(button?.textContent).toBe("Copy worktree command");
    expect(menu?.contains(button ?? null)).toBe(true);
    expect(button?.compareDocumentPosition(danger!) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await clickCopy();
    expect(asked).toEqual(["T-1"]);
    expect(copied).toEqual(["cd '/repo/.zelio/worktrees/T-1'"]);
    expect(container.querySelector("[data-worktree-copy]")?.textContent).toBe("Copied");
    expect(container.querySelector("[data-worktree-error]")).toBeNull();
  });

  it("shows the refusal as a line in the menu and copies nothing when there is no checkout", async () => {
    await render({
      onWorktree: async () => {
        throw new Error("ticket checkout is missing");
      },
    });

    await clickCopy();
    expect(container.querySelector("[data-worktree-error]")?.textContent).toBe(
      "ticket checkout is missing",
    );
    expect(copied).toEqual([]);
    expect(container.querySelector("[data-worktree-copy]")?.textContent).toBe(
      "Copy worktree command",
    );
  });

  it("offers no worktree command where the board has no checkout to read", async () => {
    await render({});
    expect(container.querySelector("[data-worktree-copy]")).toBeNull();
    expect(container.querySelector("[data-ticket-danger-zone]")).not.toBeNull();
  });
});

describe("the effort a run will spend", () => {
  it("shows the level the planner chose, marked as its call", () => {
    const html = panel({ ticketPatch: { thinking: "high" } });

    expect(html).toContain('data-ticket-thinking="high"');
    expect(html).toContain("high");
    expect(html).toContain("chosen by the planner");
  });

  it("falls back to the assigned profile's level when the card carries none", () => {
    const html = panel({ profiles: [profile("developer", "medium")] });

    expect(html).toContain('data-ticket-thinking="medium"');
    expect(html).toContain("medium");
    expect(html).not.toContain("chosen by the planner");
  });

  it("shows no effort row when neither the card nor a profile says", () => {
    expect(panel()).not.toContain("data-ticket-thinking");
  });
});
