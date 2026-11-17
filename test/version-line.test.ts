// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/web/App.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const profile = {
  name: "developer",
  harness: "",
  model: "",
  thinking: "low",
  touchesRepo: true,
  extraPrompt: "",
};

/**
 * Mounts App at #/board with /api/* stubbed the way the Mac answers. The
 * version answer is the only thing each case changes.
 */
describe("the Last updated line shows the running CLI version", () => {
  let container: HTMLDivElement;
  let root: Root;
  let version: () => Response | Promise<Response>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.localStorage.removeItem("zelio.repoFilter");
    version = () => json({ version: "1", protocol: 1, build: "test", cliVersion: "0.4.2" });
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        if (init?.method === "POST") return json({});
        switch (path) {
          case "/api/me":
            return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
          case "/api/repos":
            return json({
              home: { name: "zelio", root: "/work/zelio" },
              repos: [],
              folderPicker: false,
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
          case "/api/version":
            return version();
          case "/api/profiles":
            return json({ profiles: [profile] });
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
          case "/api/setup":
            return json({
              setup: {
                version: 1,
                harness: "pi",
                model: "",
                plannerModel: "x",
                developerModel: "x",
                effectiveHarness: "pi",
                effectiveDeveloperModel: "x",
                modelChosen: true,
                completedAt: null,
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
    window.localStorage.removeItem("zelio.repoFilter");
  });

  const mount = async () => {
    window.location.hash = "#/board";
    await act(async () => {
      root.render(createElement(App));
    });
  };

  /** The Last updated paragraph, once the first snapshot has landed. */
  const updatedLine = () =>
    [...container.querySelectorAll("p")].find((item) => item.textContent?.includes("Last updated"));

  it("shows v<version> at the right edge of the Last updated line", async () => {
    await mount();
    await vi.waitFor(() => expect(updatedLine()).toBeTruthy(), { timeout: 15_000 });
    await vi.waitFor(() => expect(updatedLine()?.textContent).toContain("v0.4.2"), {
      timeout: 15_000,
    });
    const spans = [...updatedLine()!.querySelectorAll("span")];
    expect(spans[0]!.textContent).toMatch(/^Last updated /);
    expect(spans.at(-1)!.textContent).toBe("v0.4.2");
  });

  it("keeps Last updated and shows no version when the version request fails", async () => {
    version = () => json({ error: "boom" }, 500);
    await mount();
    await vi.waitFor(() => expect(updatedLine()).toBeTruthy(), { timeout: 15_000 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(updatedLine()!.textContent).toMatch(/^Last updated /);
    expect(updatedLine()!.textContent).not.toContain("v0.4.2");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows no version when the CLI could not read its package version", async () => {
    version = () => json({ version: "1", protocol: 1, build: "test", cliVersion: "unknown" });
    await mount();
    await vi.waitFor(() => expect(updatedLine()).toBeTruthy(), { timeout: 15_000 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(updatedLine()!.textContent).not.toContain("unknown");
    expect(updatedLine()!.querySelectorAll("span")).toHaveLength(1);
  });
});
