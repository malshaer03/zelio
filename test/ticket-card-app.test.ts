// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import type { AgentRunRecord, Snapshot, Ticket } from "../src/web/lib/api.js";

const ticket: Ticket = {
  id: "T-122",
  title: "Name a ticket's branch from its title in conventional form",
  goal: "Display the useful run context without opening the card.",
  out_of_scope: "Changing the ticket drawer.",
  acceptance: "The column card shows its PR, profile, branch, and spend.",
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

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

function apiResponse(input: RequestInfo | URL): Response {
  const { pathname } = new URL(String(input), window.location.href);
  switch (pathname) {
    case "/api/me":
      return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
    case "/api/snapshot":
      return json(snapshot, { etag: '"board-1"' });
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
      return json({ settings: { maxAgents: 2, plannerThinking: "high" } });
    case "/api/repo":
      return json({ name: "zelio", indexing: false, index: null });
    case "/api/tickets/T-122":
      return json({ ticket, comments: [], run: runRecord });
    case "/api/tickets/T-122/diff":
      return json({
        files: [
          { path: "src/example.ts", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n+example" },
        ],
        additions: 1,
        deletions: 0,
      });
    default:
      throw new Error(`Unexpected API request: ${pathname}`);
  }
}

describe("ticket brief on the board route", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => Promise.resolve(apiResponse(input))),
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
    expect(container.querySelector('[data-run-status="done"]')).toBeNull();
    expect(container.querySelector('[data-ticket-status="done"]')).not.toBeNull();
    expect(container.querySelector('[data-thinking-level="high"]')).not.toBeNull();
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

  it("keeps ticket sections available while switching between them", async () => {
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
    await vi.waitFor(() => expect(document.querySelector("[data-ticket-panel]")).not.toBeNull(), {
      timeout: 15_000,
    });
    await vi.waitFor(
      () =>
        expect(
          document.querySelector<HTMLButtonElement>(
            'nav[aria-label="Ticket sections"] button:nth-child(2)',
          )?.disabled,
        ).toBe(false),
      { timeout: 15_000 },
    );
    const nav = document.querySelector('nav[aria-label="Ticket sections"]')!;
    const tab = (label: string) =>
      Array.from(nav.querySelectorAll("button")).find((button) =>
        button.textContent?.includes(label),
      )!;
    expect(document.querySelector("[data-ticket-panel] aside")).toBeNull();
    for (const label of ["Code changes", "Activity", "Comments", "Spec", "Settings", "Overview"]) {
      act(() => tab(label).click());
      expect(tab(label).getAttribute("aria-current")).toBe("page");
      expect(nav.isConnected).toBe(true);
    }
    expect(document.querySelector('[aria-label="Brief"]')).not.toBeNull();
  });

  it("prints the same recorded branch in the drawer App opens", async () => {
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
    const drawerBranch = document.querySelector("[data-ticket-panel] [data-ticket-branch]");
    expect(drawerBranch?.getAttribute("data-ticket-branch")).toBe("docs/ticket-render");
    expect(document.querySelector("[data-ticket-panel]")?.textContent).toContain("test-model");
    expect(document.querySelector("[data-ticket-panel]")?.textContent).toContain("codex");
    expect(document.body.textContent).not.toContain("zelio/T-122");
  });
});
