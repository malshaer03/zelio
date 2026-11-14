// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

describe("provider integrations through App", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/integrations";
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.href).pathname;
        switch (path) {
          case "/api/me":
            return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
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
            return json({
              providers: {
                installed: { pi: false, claude: true, codex: true },
                claude: { ok: true, method: "claude.ai" },
                openai: { ok: true, method: "chatgpt" },
                piOpenAISubscription: { ok: false, message: "not connected" },
                piOpenAIKey: { ok: false, message: "not connected" },
                deepseek: { ok: false, message: "not connected" },
                googleSubscription: { ok: false, message: "not connected" },
                googleApiKey: { ok: false, message: "not connected" },
              },
            });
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
    expect(container.textContent).toContain(
      "Run `claude auth login` in a terminal on the board machine.",
    );
  });
});
