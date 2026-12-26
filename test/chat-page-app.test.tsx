// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import { isNearBottom } from "../src/web/components/plan-panel.js";
import type { Snapshot } from "../src/web/lib/api.js";

const snapshot: Snapshot = {
  rev: 1,
  tickets: [],
  archived: [],
  runs: {},
  costs: {},
  turnStatus: null,
  runStatuses: [],
  serverTime: "2026-12-25T00:00:00.000Z",
};

const threads = [
  {
    id: "thread-a",
    title: "Fix the auth timeout",
    pinned: true,
    archived_at: null,
    created_at: "2026-12-25T00:00:00.000Z",
    updated_at: "2026-12-25T01:00:00.000Z",
    messages: 2,
    environment: "local",
    repo: null,
    pr_url: "https://github.com/o/r/pull/42",
  },
  {
    id: "thread-b",
    title: "Landing page copy",
    pinned: false,
    archived_at: null,
    created_at: "2026-12-25T00:00:00.000Z",
    updated_at: "2026-12-25T00:30:00.000Z",
    messages: 2,
    environment: "local",
    repo: "cloud",
  },
];

function conversation(id: string) {
  return {
    id,
    messages: [
      { role: "user", content: "hello there", kind: "message" },
      {
        role: "assistant",
        content: `reply in ${id} **bold**`,
        kind: "message",
        durationMs: 66_000,
        actions: [{ tool: "read", label: "Reading README.md" }],
      },
    ],
    plan: null,
  };
}

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers() },
  });
}
function headers() {
  return {};
}

describe("chat autoscroll geometry", () => {
  it("is near the bottom within the threshold, and not above it", () => {
    expect(isNearBottom(800, 200, 1000)).toBe(true);
    expect(isNearBottom(750, 200, 1000)).toBe(true);
    expect(isNearBottom(700, 200, 1000)).toBe(false);
    expect(isNearBottom(0, 200, 1000)).toBe(false);
  });
});

describe("chat mode, through App at #/chat", () => {
  let container: HTMLDivElement;
  let root: Root;
  let requests: string[];

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.localStorage.clear();
    window.location.hash = "#/chat";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    requests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const raw = String(input);
        requests.push(
          `${init?.method ?? "GET"} ${raw} ${typeof init?.body === "string" ? init.body : ""}`,
        );
        const url = new URL(raw, window.location.href);
        switch (url.pathname) {
          case "/api/me":
            return Promise.resolve(
              json({ principal: { kind: "local" }, capabilities: ["board:write"], build: "test" }),
            );
          case "/api/snapshot":
            return Promise.resolve(json(snapshot));
          case "/api/profiles":
            return Promise.resolve(json({ profiles: [] }));
          case "/api/orchestrator/threads":
            if (init?.method === "POST") {
              return Promise.resolve(
                json({
                  conversation: {
                    id: "thread-new",
                    messages: [],
                    plan: null,
                    environment: "local",
                  },
                }),
              );
            }
            return Promise.resolve(json({ conversations: threads }));
          case "/api/orchestrator": {
            const id = url.searchParams.get("conversationId") ?? "thread-a";
            return Promise.resolve(json({ conversation: conversation(id) }));
          }
          case "/api/orchestrator/threads/meta": {
            const body = JSON.parse(String(init?.body ?? "{}")) as {
              conversationId?: string;
              environment?: string;
            };
            return Promise.resolve(
              json({
                conversation: {
                  id: body.conversationId ?? "thread-a",
                  title: "Thread",
                  pinned: false,
                  archived_at: null,
                  created_at: "2026-12-25T00:00:00.000Z",
                  updated_at: "2026-12-25T01:00:00.000Z",
                  messages: 0,
                  repo: null,
                  environment: body.environment ?? "local",
                },
              }),
            );
          }
          case "/api/orchestrator/chat/stream":
            return Promise.resolve(
              new Response(
                `data: ${JSON.stringify({ type: "delta", text: "streamed hi" })}\n\n` +
                  `data: ${JSON.stringify({ type: "done", conversation: conversation("thread-new") })}\n\n`,
                { status: 200, headers: { "content-type": "text/event-stream" } },
              ),
            );
          case "/api/workflows":
            return Promise.resolve(json({ workflows: {} }));
          case "/api/settings":
            return Promise.resolve(json({ settings: { maxAgents: 2 } }));
          case "/api/repo":
            return Promise.resolve(json({ name: "zelio", indexing: false, index: null }));
          case "/api/repos":
            return Promise.resolve(
              json({
                home: { name: "zelio", root: "/tmp/zelio" },
                repos: [
                  { name: "cloud", root: "/tmp/cloud", added_at: "2026-12-25T00:00:00.000Z" },
                ],
                folderPicker: false,
              }),
            );
          default:
            return Promise.resolve(json({}));
        }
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
    window.localStorage.clear();
    window.location.hash = "";
    vi.unstubAllGlobals();
  });

  it("lists threads, loads the active one, and switches on click", async () => {
    await act(async () => {
      root.render(createElement(App));
    });

    await vi.waitFor(
      () => {
        if (!container.textContent?.includes("Fix the auth timeout")) {
          throw new Error("thread list has not rendered");
        }
      },
      { timeout: 15_000 },
    );
    expect(container.textContent).toContain("Landing page copy");
    // The thread whose ticket opened a PR carries the PR icon/link.
    const prLink = container.querySelector<HTMLAnchorElement>('a[aria-label^="Pull request"]');
    expect(prLink?.getAttribute("href")).toBe("https://github.com/o/r/pull/42");
    // Fork is offered per thread row.
    expect(
      container.querySelector('button[aria-label="Fork thread Fix the auth timeout"]'),
    ).not.toBeNull();
    // A completed turn reports how long it worked, pi-gui style.
    await vi.waitFor(() => expect(container.textContent).toContain("Worked for 1m 6s"), {
      timeout: 15_000,
    });
    // The transcript and composer sit in a centered column, pi-gui style.
    const columns = container.querySelectorAll("[data-chat-column]");
    expect(columns.length).toBeGreaterThanOrEqual(2);
    for (const column of columns) {
      expect(column.classList.contains("mx-auto")).toBe(true);
      expect(column.classList.contains("max-w-3xl")).toBe(true);
    }
    // The model picker lives inside the composer box (pi-gui shape), and
    // agent prose is the same size as the user's own messages.
    const picker = container.querySelector('button[aria-label^="Chat:"]');
    expect(picker?.closest("[data-composer-box]")).not.toBeNull();
    expect(
      container.querySelector("[data-markdown]")?.parentElement?.classList.contains("text-[13px]"),
    ).toBe(true);
    // Autoscroll: following by default; scrolling up stops the follow and
    // offers a jump-to-latest pill instead of yanking the view back down.
    expect(container.querySelector("[data-chat-jump]")).toBeNull();
    const scrollerEl = container.querySelector("[data-chat-scroller]");
    expect(scrollerEl).not.toBeNull();
    Object.defineProperties(scrollerEl as HTMLElement, {
      scrollHeight: { value: 1000, configurable: true },
      clientHeight: { value: 200, configurable: true },
    });
    (scrollerEl as HTMLElement).scrollTop = 0;
    await act(async () => {
      scrollerEl?.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(container.querySelector("[data-chat-jump]")).not.toBeNull(), {
      timeout: 15_000,
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-chat-jump]")?.click();
    });
    await vi.waitFor(() => expect(container.querySelector("[data-chat-jump]")).toBeNull(), {
      timeout: 15_000,
    });
    // Assistant prose renders as Markdown, not raw asterisks.
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    // Ghost composer chips (pi-gui shape), a context ring, and the expandable
    // per-turn tool-activity card.
    expect(picker?.classList.contains("border-transparent")).toBe(true);
    expect(container.querySelector("[data-context-ring]")).not.toBeNull();
    const activity = container.querySelector("details");
    expect(activity?.textContent).toContain("Reading README.md");
    expect(activity?.textContent).toContain("tool calls");
    await vi.waitFor(() => expect(container.textContent).toContain("reply in thread-a"), {
      timeout: 15_000,
    });
    // The New thread affordance is on the chat surface, not buried in a menu.
    const newThread = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("New thread"),
    );
    expect(newThread).toBeTruthy();
    // The composer carries pi-gui's per-thread controls: harness/model picker,
    // thinking level, and a context indicator for this thread.
    expect(container.querySelector('button[aria-label^="Chat:"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label^="Chat effort"]')).not.toBeNull();
    const context = container.querySelector('[aria-label^="Estimated context"]');
    expect(context).not.toBeNull();
    expect(context?.getAttribute("aria-label")).toContain("tokens");
    // The composer agrees with the server's cap: it stops at the limit and
    // shows the count, instead of accepting text the route then refuses.
    const composer = container.querySelector("textarea");
    expect(composer?.getAttribute("maxlength")).toBe("4000");
    expect(container.textContent).toContain("0/4000");
    // Local/Worktree environment pick: Local is assumed until the user chooses.
    const localBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Local environment"]',
    );
    const worktreeBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Worktree environment"]',
    );
    expect(localBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(worktreeBtn?.getAttribute("aria-pressed")).toBe("false");
    // A thread that already has messages is locked: the agent started locally.
    expect(worktreeBtn?.disabled).toBe(true);

    const row = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Landing page copy"),
    );
    expect(row).toBeTruthy();
    await act(async () => {
      row?.click();
    });
    await vi.waitFor(() => expect(container.textContent).toContain("reply in thread-b"), {
      timeout: 15_000,
    });
    expect(requests.some((r) => r.includes("conversationId=thread-b"))).toBe(true);
    expect(window.localStorage.getItem("zelio.activeThread")).toBe("thread-b");

    // Pick project: threads group under their project. On a started thread
    // the composer picker is locked, showing the project it acts on.
    const projectPick = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Pick project"]',
    );
    expect(projectPick).not.toBeNull();
    expect([...(projectPick?.options ?? [])].map((o) => o.textContent)).toContain("cloud");
    // The active thread here is thread-b, dedicated to the cloud project.
    expect(container.querySelector("[data-active-project]")?.textContent).toContain("cloud");
    expect(projectPick?.disabled).toBe(true);
    expect(projectPick?.value).toBe("cloud");
    // The picker hugs the selected project name instead of stretching to
    // the longest option: an invisible mirror label sizes the pill.
    expect(container.querySelector('[data-project-picker-label=""]')?.textContent).toBe("cloud");
    expect(projectPick?.className).toContain("[field-sizing:content]");
    expect(projectPick?.className).not.toContain("min-w-");
    // Clicking a project heading collapses its threads, and expands them
    // again: the whole title row is the toggle, with the chevron at the
    // end of the container.
    const collapseCloud = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse cloud threads"]',
    );
    expect(collapseCloud).not.toBeNull();
    expect(collapseCloud?.className).toContain("w-full");
    expect(collapseCloud?.lastElementChild?.className).toContain("ml-auto");
    // Click the title text itself, not just anywhere on the button.
    const cloudTitle = [...(collapseCloud?.querySelectorAll("span") ?? [])].find(
      (span) => span.textContent === "cloud",
    );
    expect(cloudTitle).toBeTruthy();
    await act(async () => {
      cloudTitle?.click();
    });
    await vi.waitFor(() => {
      if (container.textContent?.includes("Landing page copy")) {
        throw new Error("cloud group did not collapse");
      }
    });
    const expandCloud = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand cloud threads"]',
    );
    expect(expandCloud?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      expandCloud?.click();
    });
    await vi.waitFor(() => {
      if (!container.textContent?.includes("Landing page copy")) {
        throw new Error("cloud group did not expand");
      }
    });
    // Opening a new thread puts the picker where "Describe what to build"
    // was: a rounded pill in the empty state. Picking there re-dedicates
    // the fresh thread before its first message.
    const opener = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("New thread"),
    );
    await act(async () => {
      opener?.click();
    });
    await vi.waitFor(
      () => {
        const picks = container.querySelectorAll<HTMLSelectElement>(
          'select[aria-label="Pick project"]',
        );
        if (picks.length < 2 || picks[0]?.disabled) {
          throw new Error("fresh thread project pill has not rendered");
        }
      },
      { timeout: 15_000 },
    );
    expect(container.textContent).not.toContain("Describe what to build");
    const emptyPick = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Pick project"]',
    );
    expect(emptyPick?.className).toContain("rounded-full");
    expect(emptyPick?.className).not.toContain("min-w-[230px]");
    await act(async () => {
      if (emptyPick) emptyPick.value = "cloud";
      emptyPick?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await vi.waitFor(
      () => {
        if (
          !requests.some(
            (r) =>
              r.includes("/api/orchestrator/threads/meta") &&
              r.includes('"repo":"cloud"') &&
              r.includes('"conversationId":"thread-new"'),
          )
        ) {
          throw new Error("fresh thread was not re-dedicated to the picked project");
        }
      },
      { timeout: 15_000 },
    );
    const dedicated = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("New thread"),
    );
    await act(async () => {
      dedicated?.click();
    });
    await vi.waitFor(
      () => {
        if (!requests.some((r) => r.includes('"repo":"cloud"'))) {
          throw new Error("new thread did not carry the picked project");
        }
      },
      { timeout: 15_000 },
    );

    // On a fresh thread the pick is open: choose Worktree before anything runs.
    const fresh = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("New thread"),
    );
    await act(async () => {
      fresh?.click();
    });
    await vi.waitFor(
      () => {
        const btn = container.querySelector<HTMLButtonElement>(
          'button[aria-label="Worktree environment"]',
        );
        if (!btn || btn.disabled) throw new Error("fresh thread pick is not open");
      },
      { timeout: 15_000 },
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Worktree environment"]')
        ?.click();
    });
    await vi.waitFor(
      () => {
        const btn = container.querySelector<HTMLButtonElement>(
          'button[aria-label="Worktree environment"]',
        );
        if (btn?.getAttribute("aria-pressed") !== "true")
          throw new Error("worktree pick did not stick");
      },
      { timeout: 15_000 },
    );
    expect(
      requests.some(
        (r) =>
          r.includes("/api/orchestrator/threads/meta") && r.includes('"environment":"worktree"'),
      ),
    ).toBe(true);
    expect(window.localStorage.getItem("zelio.chatEnvironment")).toBe("worktree");

    // A send from chat carries the composer's own harness choice explicitly,
    // so the thread does not silently fall back to board planner defaults.
    const composerBox = container.querySelector<HTMLTextAreaElement>("textarea");
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(composerBox, "hello independent thread");
      composerBox?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sendButton = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
    await act(async () => {
      sendButton?.click();
    });
    await vi.waitFor(
      () => {
        if (
          !requests.some(
            (r) =>
              r.includes("/api/orchestrator/chat/stream") &&
              r.includes('"harness":"pi"') &&
              r.includes('"conversationId":"thread-new"'),
          )
        ) {
          throw new Error("chat send did not carry harness + thread id");
        }
      },
      { timeout: 15_000 },
    );
  });
});
