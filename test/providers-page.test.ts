// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import { MobileMore } from "../src/web/components/mobile-pages.js";
import { NAV } from "../src/web/components/sidebar.js";
import type { Page } from "../src/web/lib/pages.js";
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
  let hiddenModels: Record<string, string[]>;
  let modelDiscoveryFails = false;
  let modelDiscoveryEmpty = false;
  let modelDiscoveryRejects = false;
  let modelDiscoveryPending = false;
  let settingsSaveFails = false;

  const buttons = (text: string) =>
    [...container.querySelectorAll("button")].filter((button) => button.textContent === text);

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/integrations";
    providers = idleProviders();
    principal = "local";
    posts = [];
    hiddenModels = {};
    modelDiscoveryFails = false;
    modelDiscoveryEmpty = false;
    modelDiscoveryRejects = false;
    modelDiscoveryPending = false;
    settingsSaveFails = false;
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        if (init?.method === "PUT" && path === "/api/settings") {
          const body = JSON.parse(String(init.body));
          if (settingsSaveFails) return new Response("failed", { status: 500 });
          hiddenModels = body.hiddenModels;
          return json({ settings: { maxAgents: 2, plannerThinking: "high", hiddenModels } });
        }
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
              settings: {
                maxAgents: 2,
                plannerThinking: "high",
                testsFirstEnabled: true,
                hiddenModels,
              },
            });
          case "/api/agent-models": {
            if (modelDiscoveryRejects) throw new Error("network unavailable");
            if (modelDiscoveryPending) await new Promise(() => {});
            const harness =
              new URL(String(input), window.location.href).searchParams.get("harness") ?? "claude";
            return json({
              harness,
              models:
                modelDiscoveryFails || modelDiscoveryEmpty ? [] : ["model-visible", "model-hidden"],
              hiddenModels: hiddenModels[harness] ?? [],
              error: modelDiscoveryFails ? "CLI failed" : null,
            });
          }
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

  /** The model switches of one harness, read from its own box. */
  const modelSwitches = (harness: string) =>
    [
      ...(container
        .querySelector(`[aria-label="${harness} models"]`)
        ?.querySelectorAll('[role="switch"]') ?? []),
    ] as HTMLButtonElement[];

  /** The Deselect all / Select all button inside one harness's box. */
  const bulkButton = (harness: string) =>
    [
      ...container
        .querySelector(`[aria-label="${harness} models"]`)!
        .closest("details")!
        .querySelectorAll("button"),
    ].find(
      (button) => button.textContent === "Deselect all" || button.textContent === "Select all",
    );

  /** Opens a harness box the way a person does: by its summary row. */
  const openBox = async (name: string) => {
    const row = [...container.querySelectorAll("summary")].find((item) =>
      item.textContent?.includes(name),
    );
    await act(async () => row!.parentElement!.setAttribute("open", ""));
  };

  it("lists each harness's models as switches inside its box, persists a hide choice across reload, and reports failed discovery", async () => {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("model-hidden"));

    // No standalone checkboxes, and the models sit inside a collapsed box.
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    const claudeBox = modelSwitches("claude")[0]!.closest("details")!;
    expect(claudeBox.hasAttribute("open")).toBe(false);
    expect(claudeBox.textContent).toContain("Claude Code");
    expect(modelSwitches("claude").map((item) => item.getAttribute("aria-checked"))).toEqual([
      "true",
      "true",
    ]);

    await openBox("Claude Code");
    await openBox("OpenAI Codex");
    await act(async () => {
      modelSwitches("claude")[0]!.click();
      modelSwitches("claude")[1]!.click();
      modelSwitches("codex")[0]!.click();
    });
    await vi.waitFor(() => {
      expect(hiddenModels.claude).toEqual(["model-visible", "model-hidden"]);
      expect(hiddenModels.codex).toEqual(["model-visible"]);
    });
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("model-hidden"));
    await openBox("Claude Code");
    await openBox("OpenAI Codex");
    expect(
      [...modelSwitches("claude"), ...modelSwitches("codex")].map((item) =>
        item.getAttribute("aria-checked"),
      ),
    ).toEqual(["false", "false", "false", "true"]);
    act(() => root.unmount());
    modelDiscoveryFails = true;
    root = createRoot(container);
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("Could not list models"));
    act(() => root.unmount());
    modelDiscoveryFails = false;
    modelDiscoveryEmpty = true;
    root = createRoot(container);
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("No models available"));
    act(() => root.unmount());
    modelDiscoveryEmpty = false;
    modelDiscoveryRejects = true;
    root = createRoot(container);
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("Could not list models"));
    expect(container.textContent).not.toContain("Loading models…");
  });

  it("reports a failed model visibility save and leaves the switch in its previous position", async () => {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("model-visible"));
    await openBox("Claude Code");
    settingsSaveFails = true;
    const toggle = modelSwitches("claude")[0]!;
    await act(async () => toggle.click());
    await vi.waitFor(() =>
      expect(container.textContent).toContain("could not save settings (500)"),
    );
    expect(hiddenModels).toEqual({});
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("turns one harness's models all off and back on from its box, leaving the other harness alone across reload", async () => {
    hiddenModels = { codex: ["model-hidden"] };
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("model-hidden"));
    await openBox("Claude Code");
    await openBox("OpenAI Codex");

    await act(async () => bulkButton("claude")!.click());
    await vi.waitFor(() => expect(bulkButton("claude")!.textContent).toBe("Select all"));
    expect(hiddenModels).toEqual({
      claude: ["model-visible", "model-hidden"],
      codex: ["model-hidden"],
    });
    expect(modelSwitches("claude").map((item) => item.getAttribute("aria-checked"))).toEqual([
      "false",
      "false",
    ]);
    expect(modelSwitches("codex").map((item) => item.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);
    expect(bulkButton("codex")!.textContent).toBe("Deselect all");

    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("model-hidden"));
    await openBox("Claude Code");
    await vi.waitFor(() => expect(bulkButton("claude")!.textContent).toBe("Select all"));
    expect(modelSwitches("claude").map((item) => item.getAttribute("aria-checked"))).toEqual([
      "false",
      "false",
    ]);

    await act(async () => bulkButton("claude")!.click());
    await vi.waitFor(() => expect(bulkButton("claude")!.textContent).toBe("Deselect all"));
    expect(hiddenModels).toEqual({ claude: [], codex: ["model-hidden"] });
    expect(modelSwitches("claude").map((item) => item.getAttribute("aria-checked"))).toEqual([
      "true",
      "true",
    ]);

    await act(async () => modelSwitches("claude")[0]!.click());
    await vi.waitFor(() =>
      expect(modelSwitches("claude")[0]!.getAttribute("aria-checked")).toBe("false"),
    );
    expect(bulkButton("claude")!.textContent).toBe("Deselect all");
    await act(async () => modelSwitches("claude")[1]!.click());
    await vi.waitFor(() => expect(bulkButton("claude")!.textContent).toBe("Select all"));
  });

  it("leaves every switch and the bulk button as they were when the save fails", async () => {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("model-visible"));
    await openBox("Claude Code");
    settingsSaveFails = true;
    await act(async () => bulkButton("claude")!.click());
    await vi.waitFor(() =>
      expect(container.textContent).toContain("could not save settings (500)"),
    );
    expect(hiddenModels).toEqual({});
    expect(modelSwitches("claude").map((item) => item.getAttribute("aria-checked"))).toEqual([
      "true",
      "true",
    ]);
    expect(bulkButton("claude")!.textContent).toBe("Deselect all");
  });

  it("offers no Deselect all / Select all button while a harness's models are loading, empty or failed", async () => {
    modelDiscoveryPending = true;
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("Loading models…"));
    expect(buttons("Deselect all")).toHaveLength(0);
    expect(buttons("Select all")).toHaveLength(0);
    act(() => root.unmount());

    modelDiscoveryPending = false;
    modelDiscoveryEmpty = true;
    root = createRoot(container);
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("No models available"));
    expect(buttons("Deselect all")).toHaveLength(0);
    expect(buttons("Select all")).toHaveLength(0);
    act(() => root.unmount());

    modelDiscoveryEmpty = false;
    modelDiscoveryFails = true;
    root = createRoot(container);
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(container.textContent).toContain("Could not list models"));
    expect(buttons("Deselect all")).toHaveLength(0);
    expect(buttons("Select all")).toHaveLength(0);
  });

  it("shows OpenCode's box with its connection, sign-in instruction and models", async () => {
    providers = {
      ...idleProviders(),
      installed: { ...idleProviders().installed, opencode: true },
      opencode: { ok: true, method: "none" },
    };
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(modelSwitches("opencode")).toHaveLength(2), {
      timeout: 15_000,
    });
    const box = modelSwitches("opencode")[0]!.closest("details")!;
    expect(box.querySelector("summary")?.textContent).toContain("OpenCode");
    expect(box.querySelector("summary")?.textContent).toContain("Credentials found");
    await openBox("OpenCode");
    expect(box.textContent).toContain("OpenCode providers");
  });

  it("names the rail entry Providers with a server glyph and opens a page eyebrowed Providers", async () => {
    window.location.hash = "#/board";
    await act(async () => root.render(createElement(App)));
    const rail = container.querySelector<HTMLButtonElement>('button[aria-label="Providers"]');
    expect(rail).toBeTruthy();
    expect(rail!.querySelector(".lucide-server")).toBeTruthy();
    expect(rail!.querySelector(".lucide-blocks")).toBeNull();
    expect(rail!.textContent).toContain("Providers");
    expect(container.querySelector('button[aria-label="Integrations"]')).toBeNull();

    await act(async () => rail!.click());
    await vi.waitFor(() => expect(container.textContent).toContain("AI providers"));
    const eyebrow = [...container.querySelectorAll("p, span, div")].find(
      (node) => node.children.length === 0 && node.textContent === "Providers",
    );
    expect(eyebrow).toBeTruthy();
    expect(container.textContent).toContain("Claude Code");
    expect(container.textContent).toContain("No credentials detected");
  });

  it("lists Providers in the phone More list, in place of Integrations", async () => {
    const posted: Page[] = [];
    act(() =>
      root.render(createElement(MobileMore, { onNavigate: (page: Page) => posted.push(page) })),
    );
    const rows = [...container.querySelectorAll("button")];
    const providersRow = rows.find((row) => row.textContent?.trim() === "Providers");
    expect(providersRow).toBeTruthy();
    expect(rows.some((row) => row.textContent?.includes("Integrations"))).toBe(false);
    await act(async () => providersRow!.click());
    expect(posted).toEqual(["integrations"]);
    expect(NAV.find((item) => item.id === "integrations")?.label).toBe("Providers");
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
    // Pi's two subscriptions and OpenCode's `opencode auth login` keep a copy step.
    expect(buttons("Copy instructions")).toHaveLength(4);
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
