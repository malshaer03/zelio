// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import { resultComment } from "../src/run/result.js";
import type { AgentRunRecord, RunStatus, Snapshot, Ticket } from "../src/web/lib/api.js";

const ticket: Ticket = {
  id: "T-122",
  title: "Name a ticket's branch from its title in conventional form",
  goal: "Display the **useful run context** without opening the card.",
  out_of_scope: "Changing the ticket drawer.",
  acceptance: "- [ ] The column card shows its `PR`, profile, branch, and spend.",
  likely_files: ["src/web/components/ticket-card.tsx"],
  attachments: [],
  state: "done",
  profile: "developer",
  thinking: "high",
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  pr_url: "https://github.com/example/repo/pull/122",
  branch: "docs/ticket-render",
  created_at: "2026-11-07T00:00:00.000Z",
  updated_at: "2026-11-07T00:01:00.000Z",
  confirmed_at: "2026-11-07T00:00:00.000Z",
};

const runRecord: AgentRunRecord = {
  id: "run-122",
  ticket_id: "T-122",
  attempt: 1,
  state: "completed",
  started_at: "2026-11-07T00:00:00.000Z",
  ended_at: "2026-11-07T00:01:00.000Z",
  exit_code: 0,
  git_status: "clean",
  git_diff: null,
  error: null,
  input_tokens: 100,
  output_tokens: 50,
  cost: 0.06,
  harness: "codex",
  model: "test-model",
};

const snapshot: Snapshot = {
  rev: 1,
  tickets: [ticket],
  runs: { [ticket.id]: runRecord },
  costs: { [ticket.id]: 0.06 },
  turnStatus: null,
  runStatuses: [],
  serverTime: "2026-11-07T00:01:00.000Z",
};

let principalKind: "local" | "tunnel" = "local";
let capabilities: string[] = [];
let mergeBody: string | null = null;
let mergeBlocked = false;
let mergeReads = 0;
let mergeFailing = false;
let mergePostFailing = false;
let boardRev = 1;
let tickListeners: Array<() => void> = [];
let includeManager = false;
let issueBody: string | null = null;
let issueFiled = false;
let issueStatus = 200;
let issueError = "";
let clipboardWrites: string[] = [];
let handoffPosts = 0;

const ISSUE_URL = "https://github.com/malshaer03/zelio/issues/9";
const FIX_PROMPT = "Guard the retry so the second attempt waits for the lock.";

function managerNote() {
  return {
    id: "c-manager",
    ticket_id: ticket.id,
    type: "system",
    author: "manager",
    text: "Review found a race in the retry.",
    blocker_kind: null,
    created_at: ticket.updated_at,
    actions: {
      fixPrompt: FIX_PROMPT,
      issue: issueFiled
        ? { title: "Flaky retry", body: "The retry hides a race.", url: ISSUE_URL }
        : { title: "Flaky retry", body: "The retry hides a race." },
    },
  };
}

/** Keeps the tick listeners so a test can fire a board tick like the server would. */
class QuietEventSource {
  addEventListener(type: string, listener: () => void): void {
    if (type === "tick") tickListeners.push(listener);
  }
  close(): void {}
}

function boardTick(): void {
  boardRev += 1;
  for (const listener of tickListeners) listener();
}

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

function apiResponse(input: RequestInfo | URL, init?: RequestInit): Response {
  const { pathname } = new URL(String(input), window.location.href);
  switch (pathname) {
    case "/api/me":
      return json({ principal: { kind: principalKind }, capabilities, build: "test" });
    case "/api/snapshot": {
      // A board tick only changes the board when its revision moved on.
      const etag = `"board-${boardRev}"`;
      if (new Headers(init?.headers).get("if-none-match") === etag) {
        return new Response(null, { status: 304, headers: { etag } });
      }
      return json(snapshot, { etag });
    }
    case "/api/profiles":
      return json({
        profiles: [
          {
            name: "developer",
            model: "test-model",
            harness: "codex",
            thinking: "low",
            touchesRepo: true,
            extraPrompt: "",
          },
        ],
      });
    case "/api/orchestrator":
      return json({ conversation: { messages: [], plan: null } });
    case "/api/workflows":
      return json({ workflows: {} });
    case "/api/settings":
      return json({ settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true } });
    case "/api/repo":
      return json({ name: "zelio", indexing: false, index: null });
    case "/api/tickets/T-122":
      return json({
        ticket,
        comments: [
          {
            id: "c-user",
            ticket_id: ticket.id,
            type: "comment",
            author: "user",
            text: "@developer Ready for review",
            blocker_kind: null,
            created_at: ticket.updated_at,
          },
          {
            id: "c-agent-reply",
            ticket_id: ticket.id,
            type: "comment",
            author: "developer",
            text: "I am checking the implementation now.",
            reply_to: "c-user",
            blocker_kind: null,
            created_at: ticket.updated_at,
          },
          {
            id: "c-system",
            ticket_id: ticket.id,
            type: "system",
            author: "git",
            text: "Committed the ticket changes",
            blocker_kind: null,
            created_at: ticket.updated_at,
          },
          ...(includeManager ? [managerNote()] : []),
        ],
        run: runRecord,
      });
    case "/api/tickets/T-122/diff":
      return json({
        files: [
          { path: "src/example.ts", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n+example" },
          { path: "src/next.ts", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n+next" },
        ],
        additions: 2,
        deletions: 0,
      });
    case "/api/tickets/T-122/comments/c-manager/issue":
      if (init?.method === "POST") {
        issueBody = String(init.body ?? "");
        if (issueStatus !== 200) {
          return new Response(JSON.stringify({ error: issueError }), {
            status: issueStatus,
            headers: { "content-type": "application/json" },
          });
        }
        issueFiled = true;
        return json({ url: ISSUE_URL, comment: null });
      }
      throw new Error("Unexpected GET on the issue route");
    case "/api/tickets/T-122/handoff":
      if (init?.method !== "POST") throw new Error("Unexpected GET on the handoff route");
      handoffPosts += 1;
      return json({
        ticket: { ...ticket, state: "handed_off" },
        harness: "claude",
        session: "sess-122",
        worktree: "/tmp/wt/T-122",
        command:
          "cd '/tmp/wt/T-122' && ZELIO_TICKET_TOKEN='tok' claude --resume 'sess-122' 'brief'",
      });
    case "/api/tickets/T-122/worktree":
      return json({
        path: "/tmp/wt/T-122",
        branch: "zelio/T-122",
        command: "cd '/tmp/wt/T-122'",
      });
    case "/api/tickets/T-122/merge":
      if (init?.method === "POST") {
        mergeBody = String(init.body ?? "");
        if (mergePostFailing)
          return new Response(JSON.stringify({ error: "Merge was refused" }), {
            status: 409,
            headers: { "content-type": "application/json" },
          });
        return json({ merged: true, mergedAt: "2026-11-10T12:00:00.000Z", headSha: "abc1234" });
      }
      mergeReads += 1;
      if (mergeFailing) {
        return new Response(JSON.stringify({ error: "GitHub is unreachable" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      return json({
        ready: true,
        reason: null,
        checksWarning: mergeBlocked ? "Checks (or required reviews) are not passing" : null,
        headSha: "abc1234",
        mergeStateStatus: mergeBlocked ? "BLOCKED" : "CLEAN",
        methods: ["merge", "squash"],
        defaultMethod: "squash",
      });
    default:
      throw new Error(`Unexpected API request: ${pathname}`);
  }
}

describe("ticket brief on the board route", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    ticket.state = "done";
    principalKind = "local";
    capabilities = [];
    mergeBody = null;
    mergeBlocked = false;
    mergeReads = 0;
    mergeFailing = false;
    mergePostFailing = false;
    boardRev = 1;
    tickListeners = [];
    includeManager = false;
    issueBody = null;
    issueFiled = false;
    issueStatus = 200;
    issueError = "";
    clipboardWrites = [];
    handoffPosts = 0;
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          clipboardWrites.push(text);
          return Promise.resolve();
        },
      },
    });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = apiResponse(input, init);
        // A status read takes a moment, so a refresh can be observed while it is in flight.
        if (new URL(String(input), window.location.href).pathname.endsWith("/merge")) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return response;
      }),
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window.navigator, "clipboard");
  });

  it("shows accepted evidence, limitations, and pending assurance through App's ticket drawer", async () => {
    ticket.state = "review";
    const text = resultComment({
      outcome: "ready_for_review",
      summary: "Implementation ready for human review",
      required_evidence: [
        {
          requirement: "Balance conservation",
          result: "met",
          evidence: "100000 fuzz cases passed",
          command: "forge test",
          limitations: "Not a proof of oracle safety",
        },
      ],
      remaining_assurance: [
        {
          requirement: "Independent audit",
          owner: "security reviewer",
          next_step: "Audit before deployment",
        },
      ],
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (new URL(String(input), window.location.href).pathname === "/api/tickets/T-122") {
        return json({
          ticket,
          run: runRecord,
          comments: [
            {
              id: "result",
              ticket_id: ticket.id,
              type: "done",
              text,
              author: "developer",
              blocker_kind: null,
              created_at: ticket.updated_at,
            },
          ],
        });
      }
      return apiResponse(input, init);
    });
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(
      () => expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
      { timeout: 15_000 },
    );
    await act(async () => {
      container
        .querySelector('[data-ticket-pr="122"]')
        ?.closest('[role="button"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await vi.waitFor(
      () =>
        expect(document.querySelector("[data-ticket-panel]")?.textContent).toContain(
          "owner: security reviewer",
        ),
      { timeout: 15_000 },
    );
    const panel = document.querySelector("[data-ticket-panel]")!;
    expect(panel.textContent).toContain("Not a proof of oracle safety");
    expect(panel.textContent).toContain("Remaining assurance (not completed)");
    expect(panel.textContent).toContain(
      "not a guarantee of correctness/security or authorization to deploy",
    );
  });

  it("reaches the optional additional-checks editor through App", async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => expect(container.querySelector('[aria-label="Primary"]')).not.toBeNull(),
      { timeout: 15_000 },
    );
    const clickText = (text: string) => {
      const button = [...container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes(text),
      );
      if (!button) throw new Error(`No button containing ${text}`);
      act(() => button.click());
    };
    act(() =>
      container
        .querySelector<HTMLButtonElement>('nav[aria-label="Primary"] button[aria-label="More"]')
        ?.click(),
    );
    clickText("Workflows");
    clickText("Set up workflow");

    expect(document.querySelector('[data-workflow-editor="in_progress"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Additional checks");
    expect(document.body.textContent).toContain(
      "Optional extras, such as security scans or external checks.",
    );
    expect(document.body.textContent).not.toContain("Also run checks named on the ticket");
  });

  it("shows snapshot PR, assignee, branch, run status, and cost through App", async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
      { timeout: 15_000 },
    );

    expect(container.textContent).toContain("PR #122");
    expect(container.textContent).toContain("developer");
    expect(container.querySelector('[data-ticket-branch="docs/ticket-render"]')).not.toBeNull();
    expect(container.textContent).not.toContain("zelio/T-122");
    expect(container.querySelector("[data-run-status]")).toBeNull();
    expect(container.querySelector("[data-ticket-status]")).toBeNull();
    expect(container.querySelector('[data-thinking-level="high"]')).not.toBeNull();
    expect(container.querySelector('section[data-column="done"]')?.getAttribute("aria-label")).toBe(
      "Complete",
    );
    expect(
      container.querySelector('[data-ticket-harness="codex"] [data-brand="codex"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-ticket-cost="0.06"]')).not.toBeNull();
    expect(container.textContent).toContain("$0.06");
  });

  it("reaches mobile Home, Inbox, More pages and search through the bottom navigation", async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => expect(container.querySelector('[aria-label="Primary"]')).not.toBeNull(),
      { timeout: 15_000 },
    );
    const click = (label: string) =>
      act(() => {
        container
          .querySelector<HTMLButtonElement>(
            `nav[aria-label="Primary"] button[aria-label="${label}"]`,
          )
          ?.click();
      });
    click("More");
    expect(container.querySelector('main[aria-label="More"]')?.textContent).toContain("Workflows");
    expect(container.querySelector('main[aria-label="More"]')?.textContent).toContain("Settings");
    click("Inbox");
    expect(
      container.querySelector('[aria-label="Notifications"][role="region"]')?.textContent,
    ).toContain("Nothing moved yet");
    click("Home");
    expect(container.querySelector('main[aria-label="Home"]')?.textContent).toContain(
      "Your board at a glance",
    );
    act(() =>
      container
        .querySelector<HTMLButtonElement>(
          'main[aria-label="Home"] button[aria-label="Search tickets"]',
        )
        ?.click(),
    );
    expect(document.querySelector('[role="dialog"][aria-label="Search tickets"]')).not.toBeNull();
  });

  it("opens changed files and returns to the ticket, and exposes delete only in the actions menu", async () => {
    let resolveDiff!: (response: Response) => void;
    const pendingDiff = new Promise<Response>((resolve) => {
      resolveDiff = resolve;
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (new URL(String(input), window.location.href).pathname.endsWith("/diff"))
        return pendingDiff;
      return apiResponse(input, init);
    });
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
      { timeout: 15_000 },
    );
    act(() =>
      container
        .querySelector<Element>('[data-ticket-pr="122"]')
        ?.closest<HTMLElement>('[role="button"]')
        ?.click(),
    );
    await vi.waitFor(() =>
      expect(
        document.querySelector('[aria-label="View changed files"] [role="status"]')?.textContent,
      ).toContain("Loading diff"),
    );
    const loadingButton = document.querySelector<HTMLButtonElement>(
      '[aria-label="View changed files"]',
    )!;
    expect(loadingButton.disabled).toBe(true);
    expect(loadingButton.textContent).not.toContain("No diff yet");
    act(() => loadingButton.click());
    expect(document.querySelector('[aria-label="Back to ticket"]')).toBeNull();
    await act(async () => resolveDiff(apiResponse("/api/tickets/T-122/diff")));
    await vi.waitFor(
      () =>
        expect(
          document.querySelector<HTMLButtonElement>('[aria-label="View changed files"]')?.disabled,
        ).toBe(false),
      { timeout: 15_000 },
    );
    expect(document.querySelector('[aria-label="View changed files"]')?.textContent).toContain(
      "+2",
    );
    expect(document.querySelector('[aria-label="View changed files"]')?.textContent).toContain(
      "−0",
    );
    expect(document.querySelector('[aria-label="View changed files"]')?.textContent).not.toContain(
      "Loading diff",
    );
    expect(document.querySelector('[aria-label="Ticket sections"]')).toBeNull();
    expect(document.querySelector("[data-ticket-danger-zone]")).toBeNull();
    expect(document.querySelector('[aria-label="Comments"]')).not.toBeNull();
    act(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="View changed files"]')?.click(),
    );
    expect(document.querySelector("[data-ticket-panel]")?.textContent).toContain("src/example.ts");
    const fileButtons = [
      ...document.querySelectorAll<HTMLButtonElement>("[data-ticket-panel] nav button"),
    ];
    const patchPane = document.querySelector("[data-ticket-panel] .overflow-auto.bg-surface");
    expect(fileButtons).toHaveLength(2);
    const wheel = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    act(() => patchPane?.dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(false);
    expect(document.querySelector("[data-ticket-panel]")?.textContent).toContain("+example");
    expect(fileButtons[0]!.className).toContain("bg-muted");
    act(() =>
      patchPane?.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }),
      ),
    );
    expect(fileButtons[0]!.className).toContain("bg-muted");
    act(() => fileButtons[0]!.click());
    expect(document.querySelector("[data-ticket-panel]")?.textContent).toContain("+example");
    expect(document.querySelector('[aria-label="Acceptance criteria"]')).toBeNull();
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="Back to ticket"]')?.click());
    expect(document.querySelector('[aria-label="Acceptance criteria"]')).not.toBeNull();
    act(() =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Ticket actions"]')?.click(),
    );
    expect(document.querySelector("[data-ticket-danger-zone]")).not.toBeNull();
    // A click outside the menu closes it.
    act(() => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(document.querySelector("[data-ticket-danger-zone]")).toBeNull();
  });

  it("ignores an earlier diff response after reopening a ticket", async () => {
    const resolvers: Array<(response: Response) => void> = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (new URL(String(input), window.location.href).pathname.endsWith("/diff")) {
        return new Promise<Response>((resolve) => resolvers.push(resolve));
      }
      return apiResponse(input, init);
    });
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(
      () => expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
      { timeout: 15_000 },
    );
    const open = () =>
      act(() =>
        container
          .querySelector<Element>('[data-ticket-pr="122"]')
          ?.closest<HTMLElement>('[role="button"]')
          ?.click(),
      );
    open();
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    act(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="Close ticket panel"]')?.click(),
    );
    open();
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    await act(async () => resolvers[0]!(apiResponse("/api/tickets/T-122/diff")));
    expect(document.querySelector('[aria-label="View changed files"]')?.textContent).toContain(
      "Loading diff",
    );
    await act(async () => resolvers[1]!(json({ files: [], additions: 0, deletions: 0 })));
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="View changed files"]')?.textContent).toContain(
        "No diff yet",
      ),
    );
    expect(
      document.querySelector<HTMLButtonElement>('[aria-label="View changed files"]')?.disabled,
    ).toBe(true);
  });

  it.each(["empty", "failure"])(
    "clears an earlier diff when a reopened ticket returns %s",
    async (outcome) => {
      let resolveDiff!: (response: Response) => void;
      const pendingDiff = new Promise<Response>((resolve) => {
        resolveDiff = resolve;
      });
      let requests = 0;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        if (new URL(String(input), window.location.href).pathname.endsWith("/diff")) {
          requests++;
          return requests === 1 ? apiResponse(input, init) : pendingDiff;
        }
        return apiResponse(input, init);
      });
      await act(async () => root.render(createElement(App)));
      await vi.waitFor(
        () => expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
        { timeout: 15_000 },
      );
      const open = () =>
        act(() =>
          container
            .querySelector<Element>('[data-ticket-pr="122"]')
            ?.closest<HTMLElement>('[role="button"]')
            ?.click(),
        );
      open();
      await vi.waitFor(
        () =>
          expect(
            document.querySelector<HTMLButtonElement>('[aria-label="View changed files"]')
              ?.disabled,
          ).toBe(false),
        { timeout: 15_000 },
      );
      act(() =>
        document.querySelector<HTMLButtonElement>('[aria-label="Close ticket panel"]')?.click(),
      );
      open();
      await vi.waitFor(() =>
        expect(document.querySelector('[aria-label="View changed files"]')?.textContent).toContain(
          "Loading diff",
        ),
      );
      await act(async () =>
        resolveDiff(
          outcome === "empty"
            ? json({ files: [], additions: 0, deletions: 0 })
            : new Response("error", { status: 500 }),
        ),
      );
      await vi.waitFor(() =>
        expect(document.querySelector('[aria-label="View changed files"]')?.textContent).toContain(
          "No diff yet",
        ),
      );
      const button = document.querySelector<HTMLButtonElement>(
        '[aria-label="View changed files"]',
      )!;
      expect(button.disabled).toBe(true);
      expect(button.textContent).not.toContain("+2");
    },
  );

  it("hands an in-progress ticket to the person's agent from App's actions menu", async () => {
    ticket.state = "in_progress";
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
      { timeout: 15_000 },
    );
    act(() =>
      container
        .querySelector<Element>('[data-ticket-pr="122"]')
        ?.closest<HTMLElement>('[role="button"]')
        ?.click(),
    );
    await vi.waitFor(
      () =>
        expect(
          document.querySelector<HTMLButtonElement>('button[aria-label="Ticket actions"]'),
        ).not.toBeNull(),
      { timeout: 15_000 },
    );
    act(() =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Ticket actions"]')?.click(),
    );
    expect(document.querySelector("[data-ticket-danger-zone]")).not.toBeNull();
    act(() => document.querySelector<HTMLButtonElement>("[data-handoff-ticket]")?.click());
    expect(handoffPosts).toBe(0);
    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-handoff-confirm]")?.click();
    });
    await vi.waitFor(
      () =>
        expect(document.querySelector("[data-handoff-command]")?.textContent).toContain(
          "claude --resume 'sess-122'",
        ),
      { timeout: 15_000 },
    );
    expect(handoffPosts).toBe(1);
    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-handoff-copy]")?.click();
    });
    expect(clipboardWrites[0]).toContain("ZELIO_TICKET_TOKEN='tok'");
    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-worktree-copy]")?.click();
    });
    await vi.waitFor(() => expect(clipboardWrites.at(-1)).toBe("cd '/tmp/wt/T-122'"), {
      timeout: 15_000,
    });
  });

  it("prints the same recorded branch in the drawer App opens", async () => {
    const priorRunStatuses = snapshot.runStatuses;
    snapshot.runStatuses = [
      {
        ticketId: ticket.id,
        runId: "run-live",
        label: "Checking the request",
        tool: null,
        startedAt: Date.now(),
        phase: "running",
        profile: "developer",
        requestCommentId: "c-user",
        actions: [
          {
            id: "read",
            tool: "read",
            name: "Read",
            detail: "src/a.ts",
            label: "Read src/a.ts",
            state: "done",
            startedAt: Date.now(),
          },
          {
            id: "grep",
            tool: "grep",
            name: "Grep",
            detail: "needle",
            label: "Grep needle",
            state: "done",
            startedAt: Date.now(),
          },
          {
            id: "bash",
            tool: "bash",
            name: "Bash",
            detail: "pnpm test",
            label: "Run pnpm test",
            state: "done",
            startedAt: Date.now(),
          },
        ],
      } satisfies RunStatus,
    ];
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(
      () => expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
      { timeout: 15_000 },
    );

    const card = container.querySelector('[data-ticket-branch="docs/ticket-render"]');
    expect(card).not.toBeNull();
    act(() => {
      (card as Element)
        .closest('[role="button"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await vi.waitFor(() => expect(document.querySelector("[data-ticket-panel]")).not.toBeNull(), {
      timeout: 15_000,
    });
    await vi.waitFor(
      () =>
        expect(document.querySelector("[data-ticket-panel]")?.textContent).toContain(
          "I am checking the implementation now.",
        ),
      { timeout: 15_000 },
    );
    expect(document.querySelectorAll("[data-agent-request-activity]")).toHaveLength(1);
    const drawerBranch = document.querySelector("[data-ticket-panel] [data-ticket-branch]");
    expect(drawerBranch?.getAttribute("data-ticket-branch")).toBe("docs/ticket-render");
    expect(document.querySelector("[data-ticket-panel]")?.textContent).toContain("test-model");
    expect(document.querySelector("[data-ticket-panel]")?.textContent).toContain("codex");
    expect(document.querySelector("[data-ticket-panel] [data-run-trace]")?.tagName).toBe("DETAILS");
    const runTrace = document.querySelector<HTMLDetailsElement>(
      "[data-ticket-panel] [data-run-trace]",
    )!;
    expect(runTrace.getAttribute("open")).toBeNull();
    await act(async () => {
      runTrace.open = true;
    });
    const observed = runTrace.querySelector('[aria-label="Observed actions"]')!;
    expect(observed.querySelector(".lucide-file-text")).not.toBeNull();
    expect(observed.querySelector(".lucide-search")).not.toBeNull();
    expect(observed.querySelector(".lucide-terminal")).not.toBeNull();
    expect(observed.textContent).toContain("Read src/a.ts");
    for (const label of ["Acceptance criteria"]) {
      const section = document.querySelector(`section[aria-label="${label}"]`);
      expect(section).not.toBeNull();
      expect(section?.classList.contains("border")).toBe(false);
      expect(section?.classList.contains("bg-surface")).toBe(false);
    }
    expect(document.querySelector('[aria-label="Acceptance criteria"] code')?.textContent).toBe(
      "PR",
    );
    snapshot.runStatuses = priorRunStatuses;
    expect(document.querySelector('[aria-label="Acceptance criteria"] ul li')).not.toBeNull();
    const details = document.querySelector('[aria-label="Details"]')!;
    const pr = details.querySelector('a[aria-label="Open PR #122 in details"]');
    expect(pr?.getAttribute("href")).toBe(ticket.pr_url);
    expect(pr?.querySelector("[data-github-icon]")).not.toBeNull();
    expect(details.querySelector('[aria-label="View changed files"]')?.className).toContain(
      "cursor-pointer",
    );
    await vi.waitFor(
      () =>
        expect(document.querySelector('[aria-label="Activity"]')?.textContent).toContain(
          "Committed the ticket changes",
        ),
      { timeout: 15_000 },
    );
    expect(
      document.querySelector('aside[aria-label="Ticket properties"] [aria-label="Activity"]'),
    ).not.toBeNull();
    const ticketPanel = document.querySelector("[data-ticket-panel]")!;
    const properties = ticketPanel.querySelector('aside[aria-label="Ticket properties"]')!;
    const comments = ticketPanel.querySelector('section[aria-label="Comments"]')!;
    const contentColumn = comments.parentElement!;
    expect(contentColumn.className).toContain("contents");
    expect(contentColumn.className).toContain("lg:flex-col");
    expect(properties.className).toContain("order-2");
    expect(comments.className).toContain("order-3");
    expect(comments.className).toContain("lg:order-none");
    expect(
      contentColumn.querySelector('[aria-label="Acceptance criteria"]')?.parentElement
        ?.nextElementSibling,
    ).toBe(comments);
    expect(ticketPanel.querySelector("[data-move-to]")).toBeNull();
    expect(ticketPanel.querySelector('button[title="Approval is not available yet"]')).toBeNull();
    expect(document.querySelector('[aria-label="Comments"]')?.textContent).toContain(
      "Ready for review",
    );
    expect(document.querySelector('[aria-label="Comments"]')?.textContent).not.toContain(
      "Committed the ticket changes",
    );
    expect(document.querySelector('[aria-label="Comments"] [data-system-activity]')).toBeNull();
    expect(document.querySelector('[aria-label="Discussion"]')).toBeNull();
    expect(document.querySelector("[data-workflow-section]")).toBeNull();
    expect(document.querySelector('[aria-label="Code changes preview"]')).toBeNull();
    expect(document.querySelector("[data-ticket-panel]")?.textContent).not.toContain(
      "Files touched",
    );
    expect(document.querySelector('[aria-label="Properties"]')).toBeNull();
    expect(ticketPanel.querySelector('[data-ticket-model="test-model"]')).not.toBeNull();
    expect(ticketPanel.querySelector('[data-ticket-harness="codex"]')).not.toBeNull();
    const boardCard = document.querySelector(`[aria-label="Open ${ticket.id} timeline"]`);
    expect(boardCard?.querySelector('[data-ticket-harness="codex"]')).not.toBeNull();
    expect(boardCard?.querySelector('[data-ticket-model="test-model"]')).not.toBeNull();
    expect(ticketPanel.querySelector("[data-system-activity]")?.textContent).toContain("running");
    expect(ticketPanel.querySelector('[data-ticket-thinking="high"]')).not.toBeNull();
    expect(
      ticketPanel.querySelector('a[aria-label="Open PR #122 in details"]')?.getAttribute("href"),
    ).toBe(ticket.pr_url);
    expect(document.body.textContent).not.toContain("zelio/T-122");
  });

  it("reaches the paired phone merge control through App and only offers repository methods", async () => {
    ticket.state = "review";
    principalKind = "tunnel";
    capabilities = ["board:read", "pr:merge"];
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() =>
      expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
    );
    act(() => {
      container
        .querySelector('[data-ticket-pr="122"]')
        ?.closest<HTMLElement>('[role="button"]')
        ?.click();
    });
    await vi.waitFor(() =>
      expect(document.querySelector('[data-merge-control] [role="status"]')?.textContent).toContain(
        "Ready to merge",
      ),
    );
    const main = document.querySelector<HTMLButtonElement>(
      '[data-merge-control] button[aria-label^="Merge pull request"]',
    );
    expect(main?.disabled).toBe(false);
    expect(main?.textContent).toContain("Squash and merge");
    act(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="Choose merge method"]')?.click(),
    );
    expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe(
      "Squash and merge",
    );
    expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(2);
    expect(document.body.textContent).not.toContain("Rebase and merge");
    act(() => document.querySelector<HTMLButtonElement>('[role="menuitemradio"]')?.click());
    act(() => main?.click());
    await vi.waitFor(() => expect(mergeBody).not.toBeNull());
    expect(JSON.parse(mergeBody ?? "{}")).toEqual({ method: "merge", headSha: "abc1234" });
    await vi.waitFor(() =>
      expect(document.querySelector("[data-merge-control]")?.textContent).toContain("Merged"),
    );
  });

  it("hides the merge control when the session lacks local merge capability", async () => {
    ticket.state = "review";
    principalKind = "tunnel";
    capabilities = ["board:read", "board:write"];
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() =>
      expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
    );
    act(() => {
      container
        .querySelector('[data-ticket-pr="122"]')
        ?.closest<HTMLElement>('[role="button"]')
        ?.click();
    });
    await vi.waitFor(() => expect(document.querySelector("[data-ticket-panel]")).not.toBeNull());
    expect(document.querySelector("[data-merge-control]")).toBeNull();
  });

  it("keeps merge enabled and warns inline while GitHub reports required checks pending", async () => {
    ticket.state = "review";
    capabilities = ["board:read", "pr:merge"];
    mergeBlocked = true;
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() =>
      expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
    );
    act(() => {
      container
        .querySelector('[data-ticket-pr="122"]')
        ?.closest<HTMLElement>('[role="button"]')
        ?.click();
    });
    await vi.waitFor(() =>
      expect(document.querySelector('[data-merge-control] [role="status"]')?.textContent).toContain(
        "Checks (or required reviews) are not passing",
      ),
    );
    expect(
      document.querySelector<HTMLButtonElement>(
        '[data-merge-control] button[aria-label^="Merge pull request"]',
      )?.disabled,
    ).toBe(false);
    mergeBlocked = false;
    await vi.waitFor(() => expect(mergeReads).toBeGreaterThan(1), {
      timeout: 8_000,
      interval: 100,
    });
    await vi.waitFor(
      () =>
        expect(
          document.querySelector<HTMLButtonElement>(
            '[data-merge-control] button[aria-label^="Merge pull request"]',
          )?.disabled,
        ).toBe(false),
      { timeout: 8_000, interval: 100 },
    );
  });

  it("does not flash the merge status or disable Merge when the board refreshes", async () => {
    await openReviewMergeTicket();
    await vi.waitFor(() => expect(mergeControlState()).toBe("Ready to merge|enabled"));
    const readsBefore = mergeReads;
    act(() => boardTick());
    await vi.waitFor(() => expect(mergeReads).toBeGreaterThan(readsBefore), { interval: 1 });
    // The refreshed status read is still in flight here; the panel must already show the old status.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(mergeControlState()).toBe("Ready to merge|enabled");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(mergeControlState()).toBe("Ready to merge|enabled");
  });

  it("swaps in GitHub's changed answer on the next board refresh", async () => {
    await openReviewMergeTicket();
    await vi.waitFor(() => expect(mergeControlState()).toBe("Ready to merge|enabled"));
    mergeBlocked = true;
    act(() => boardTick());
    await vi.waitFor(
      () =>
        expect(mergeControlState()).toBe("Checks (or required reviews) are not passing|enabled"),
      { timeout: 8_000, interval: 100 },
    );
    mergeBlocked = false;
    act(() => boardTick());
    await vi.waitFor(() => expect(mergeControlState()).toBe("Ready to merge|enabled"), {
      timeout: 8_000,
      interval: 100,
    });
  });

  it("keeps the last good merge status when a background refresh fails", async () => {
    await openReviewMergeTicket();
    await vi.waitFor(() => expect(mergeControlState()).toBe("Ready to merge|enabled"));
    mergeFailing = true;
    const readsBefore = mergeReads;
    act(() => boardTick());
    await vi.waitFor(() => expect(mergeReads).toBeGreaterThan(readsBefore), { interval: 10 });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(mergeControlState()).toBe("Ready to merge|enabled");
  });

  it("shows the error and keeps Merge disabled when the first merge status load fails", async () => {
    principalKind = "tunnel";
    mergeFailing = true;
    await openReviewMergeTicket();
    await vi.waitFor(() => expect(mergeControlState()).toBe("GitHub is unreachable|disabled"));
    expect(document.querySelector('[data-merge-control] [role="status"]')?.className).not.toMatch(
      /(?:^|\s)(?:hidden|truncate)(?:\s|$)/,
    );
  });

  it("shows a merge failure to a paired phone without reporting success", async () => {
    principalKind = "tunnel";
    mergePostFailing = true;
    await openReviewMergeTicket();
    await vi.waitFor(() => expect(mergeControlState()).toBe("Ready to merge|enabled"));
    act(() =>
      document
        .querySelector<HTMLButtonElement>(
          '[data-merge-control] button[aria-label^="Merge pull request"]',
        )
        ?.click(),
    );
    await vi.waitFor(() => expect(mergeControlState()).toBe("Merge was refused|disabled"));
    expect(document.querySelector('[data-merge-control] [role="status"]')?.className).not.toContain(
      "hidden",
    );
    expect(document.querySelector("[data-merge-control]")?.textContent).not.toContain("Merged");
  });

  async function openReviewMergeTicket(): Promise<void> {
    ticket.state = "review";
    capabilities = ["board:read", "pr:merge"];
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() =>
      expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
    );
    act(() => {
      container
        .querySelector('[data-ticket-pr="122"]')
        ?.closest<HTMLElement>('[role="button"]')
        ?.click();
    });
    await vi.waitFor(() => expect(document.querySelector("[data-merge-control]")).not.toBeNull());
  }

  /** The merge status text and Merge button, read together as one string. */
  function mergeControlState(): string {
    const label = document.querySelector('[data-merge-control] [role="status"]')?.textContent;
    const merge = document.querySelector<HTMLButtonElement>(
      '[data-merge-control] button[aria-label^="Merge pull request"]',
    );
    return `${label}|${merge?.disabled ? "disabled" : "enabled"}`;
  }

  async function openManagerTicket(sessionCapabilities: string[]): Promise<void> {
    ticket.state = "review";
    capabilities = sessionCapabilities;
    includeManager = true;
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() =>
      expect(container.querySelector('[data-ticket-pr="122"]')).not.toBeNull(),
    );
    act(() => {
      container
        .querySelector('[data-ticket-pr="122"]')
        ?.closest<HTMLElement>('[role="button"]')
        ?.click();
    });
    await vi.waitFor(() =>
      expect(document.querySelector('[data-ticket-panel="T-122"]')).not.toBeNull(),
    );
    await vi.waitFor(() => expect(findButton("Copy fix prompt")).toBeDefined());
  }

  function findButton(text: string): HTMLButtonElement | undefined {
    return [...document.querySelectorAll("button")].find((item) =>
      item.textContent?.includes(text),
    );
  }

  function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }

  it("files a GitHub issue from a manager comment through App after the reviewer edits it", async () => {
    await openManagerTicket(["board:read", "issue:create"]);

    act(() => findButton("Copy fix prompt")?.click());
    await vi.waitFor(() => expect(clipboardWrites).toEqual([FIX_PROMPT]));

    act(() => findButton("Create GitHub issue")?.click());
    await vi.waitFor(() =>
      expect(document.querySelector<HTMLInputElement>('[aria-label="Issue title"]')).not.toBeNull(),
    );
    const title = document.querySelector<HTMLInputElement>('[aria-label="Issue title"]');
    const body = document.querySelector<HTMLTextAreaElement>('[aria-label="Issue body"]');
    expect(title?.value).toBe("Flaky retry");
    expect(document.body.textContent).toContain("This files a public issue on malshaer03/zelio.");
    act(() => {
      if (title) typeInto(title, "Flaky retry: wait for the lock");
      if (body) typeInto(body, "Retry hides a race; edited by the reviewer.");
    });
    act(() => findButton("Create issue")?.click());

    await vi.waitFor(() => expect(issueBody).not.toBeNull());
    expect(JSON.parse(issueBody ?? "{}")).toEqual({
      title: "Flaky retry: wait for the lock",
      body: "Retry hides a race; edited by the reviewer.",
    });
    await vi.waitFor(() =>
      expect(document.querySelector(`a[href="${ISSUE_URL}"]`)?.textContent).toContain(
        "Issue filed",
      ),
    );
    expect(findButton("Create GitHub issue")).toBeUndefined();
  });

  it("offers Copy fix prompt but no issue filing without the issue capability", async () => {
    await openManagerTicket(["board:read"]);

    expect(findButton("Copy fix prompt")).toBeDefined();
    expect(findButton("Create GitHub issue")).toBeUndefined();
    // The notes live on the ticket; there is no Workflows queue to send anyone to.
    expect(findButton("View in Workflows")).toBeUndefined();
  });

  it("keeps the issue form open and shows the server's refusal inline", async () => {
    issueStatus = 409;
    issueError = "An issue was already filed for this comment";
    await openManagerTicket(["board:read", "issue:create"]);

    act(() => findButton("Create GitHub issue")?.click());
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="Issue title"]')).not.toBeNull(),
    );
    act(() => findButton("Create issue")?.click());

    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll('[role="alert"]')]
          .map((alert) => alert.textContent)
          .join(" "),
      ).toContain("An issue was already filed for this comment"),
    );
    expect(document.querySelector('[aria-label="Issue title"]')).not.toBeNull();
    expect(document.querySelector(`a[href="${ISSUE_URL}"]`)).toBeNull();
  });
});
