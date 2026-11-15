// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import type { ProviderStatuses } from "../src/web/lib/api.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

/** What /api/me sends a local board and a phone, from capabilitiesFor(). */
const LOCAL_CAPABILITIES = [
  "board:read",
  "board:write",
  "comment:write",
  "task:write",
  "config:write",
  "cloud:pair",
  "agent:run",
  "pr:merge",
  "issue:create",
  "terminal:write",
];
const PHONE_CAPABILITIES = [
  "board:read",
  "board:write",
  "comment:write",
  "task:write",
  "agent:run",
  "pr:merge",
];

const idleProviders = (): ProviderStatuses => ({
  installed: { pi: false, claude: true, codex: true },
  signIns: { claude: { state: "idle" }, codex: { state: "idle" } },
  claude: { ok: false, message: "Claude Code is installed but not signed in." },
  openai: { ok: true, method: "chatgpt" },
  piOpenAISubscription: { ok: false, message: "not connected" },
  piOpenAIKey: { ok: false, message: "not connected" },
  deepseek: { ok: false, message: "not connected" },
  googleSubscription: { ok: false, message: "not connected" },
  googleApiKey: { ok: false, message: "not connected" },
});

/** Sets an input's value the way a person's keystrokes do, so React sees the change. */
function typeInto(input: HTMLInputElement, value: string): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setValue.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("provider integrations through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let providers: ReturnType<typeof idleProviders>;
  let principal: "local" | "tunnel";
  let posts: { path: string; body: unknown }[];

  const buttons = (text: string) =>
    [...container.querySelectorAll("button")].filter((button) => button.textContent === text);

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/integrations";
    providers = idleProviders();
    principal = "local";
    posts = [];
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        if (init?.method === "POST") {
          posts.push({
            path,
            body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
          });
          if (path === "/api/providers/claude/sign-in") {
            providers.signIns.claude = { state: "running" };
            return json({ signIn: { state: "running" } });
          }
          return json({ saved: true });
        }
        switch (path) {
          case "/api/me":
            return principal === "local"
              ? json({
                  principal: { kind: "local" },
                  capabilities: LOCAL_CAPABILITIES,
                  build: "test",
                })
              : json({
                  principal: { kind: "tunnel", boardId: "board" },
                  capabilities: PHONE_CAPABILITIES,
                  build: "test",
                });
          case "/api/snapshot":
            return json({
              rev: 1,
              tickets: [],
              runs: {},
              costs: {},
              turnStatus: null,
              runStatuses: [],
              serverTime: new Date().toISOString(),
            });
          case "/api/profiles":
            return json({ profiles: [] });
          case "/api/orchestrator":
            return json({ conversation: { messages: [], plan: null } });
          case "/api/workflows":
            return json({ workflows: {} });
          case "/api/settings":
            return json({
              settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true },
            });
          case "/api/repo":
            return json({ name: "zelio", indexing: false, index: null });
          case "/api/voice":
            return json({
              ready: false,
              bin: "",
              server: "",
              model: "",
              canPrepare: false,
              reason: null,
            });
          case "/api/providers":
            return json({ providers });
          default:
            return json({});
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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders the provider controls on the Integrations route", async () => {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("Claude Code"));

    expect(container.textContent).toContain("OpenAI Codex");
    expect(container.textContent).toContain("Install Pi");
    expect(container.textContent).toContain("They do not test live provider availability.");

    const claudeRow = [...container.querySelectorAll("summary")].find((row) =>
      row.textContent?.includes("Claude Code"),
    );
    expect(claudeRow).toBeTruthy();
    await act(async () => claudeRow!.parentElement!.setAttribute("open", ""));
    expect(container.textContent).toContain("Claude subscription");
    expect(container.textContent).toContain("Anthropic API key");
    expect(container.textContent).toContain("Copy instructions");
  });

  it("swaps Copy instructions for Sign in on the Claude and Codex subscriptions and an API key field on the key rows", async () => {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("Claude Code"));

    expect(buttons("Sign in")).toHaveLength(2);
    expect(buttons("Copy instructions")).toHaveLength(3);
    expect(container.textContent).not.toContain("Run `claude auth login` in a terminal");
    expect(container.querySelectorAll('input[type="password"]')).toHaveLength(4);
    expect(container.querySelector('input[aria-label="DeepSeek API key"]')).toBeTruthy();
  });

  it("starts the Claude login with no copy step, waits, then shows signed in on the next status refresh", async () => {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(buttons("Sign in")).toHaveLength(2));

    await act(async () => buttons("Sign in")[0]!.click());
    await vi.waitFor(() => expect(container.textContent).toContain("Waiting for sign-in"));
    expect(posts).toEqual([{ path: "/api/providers/claude/sign-in", body: undefined }]);

    // The CLI's own check passes now; the next status refresh reports the row signed in.
    providers = {
      ...providers,
      signIns: { claude: { state: "idle" }, codex: { state: "idle" } },
      claude: { ok: true, method: "claude.ai" },
    };
    await vi.waitFor(() => expect(container.textContent).not.toContain("Waiting for sign-in"), {
      timeout: 15_000,
    });
    expect(container.textContent).toContain("Credentials found");
  });

  it("shows the CLI's message and Try again when a login ends without signing in", async () => {
    providers.signIns.claude = {
      state: "failed",
      message: "Login cancelled. Run claude auth login again.",
    };
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Login cancelled. Run claude auth login again."),
    );

    expect(container.textContent).toContain("No credentials detected");
    expect(container.textContent).not.toContain("Waiting for sign-in");
    expect(buttons("Try again")).toHaveLength(1);

    await act(async () => buttons("Try again")[0]!.click());
    expect(posts).toEqual([{ path: "/api/providers/claude/sign-in", body: undefined }]);
  });

  it("saves a key, clears the field, and never shows the key again", async () => {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("Claude Code"));

    const field = container.querySelector<HTMLInputElement>(
      'input[aria-label="DeepSeek API key"]',
    )!;
    await act(async () => typeInto(field, "  sk-test-123  "));
    const save = field.form!.querySelector("button")!;
    expect(save.textContent).toBe("Save");
    await act(async () => save.click());

    await vi.waitFor(() => expect(field.value).toBe(""));
    expect(posts).toEqual([{ path: "/api/providers/deepseek/key", body: { key: "sk-test-123" } }]);
    expect(container.textContent).not.toContain("sk-test-123");
  });

  it("shows neither Sign in nor Save to a phone", async () => {
    principal = "tunnel";
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("Claude Code"));

    expect(buttons("Sign in")).toHaveLength(0);
    expect(buttons("Save")).toHaveLength(0);
    expect(container.querySelectorAll('input[type="password"]')).toHaveLength(0);
    expect(container.textContent).toContain("Run `claude auth login` in a terminal");
  });
});
