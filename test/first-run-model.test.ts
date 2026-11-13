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
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("first-run model selection through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let error: string | null;
  let harness: string;
  let models: string[];
  let saved: { plannerModel: string; developerModel: string }[];
  let profileUpdates: unknown[];
  let setupComplete: boolean;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    error = null;
    harness = "codex";
    models = ["gpt-test", "gpt-other"];
    saved = [];
    profileUpdates = [];
    setupComplete = false;
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        switch (path) {
          case "/api/me":
            return Promise.resolve(
              json({ principal: { kind: "local" }, capabilities: [], build: "test" }),
            );
          case "/api/snapshot":
            return Promise.resolve(
              json({
                rev: 1,
                tickets: [],
                runs: {},
                costs: {},
                turnStatus: null,
                runStatuses: [],
                serverTime: new Date().toISOString(),
              }),
            );
          case "/api/profiles":
            return Promise.resolve(
              json({
                profiles: [
                  {
                    name: "developer",
                    harness: "",
                    model: "",
                    thinking: "low",
                    touchesRepo: true,
                    extraPrompt: "",
                  },
                ],
              }),
            );
          case "/api/orchestrator":
            return Promise.resolve(json({ conversation: { messages: [], plan: null } }));
          case "/api/workflows":
            return Promise.resolve(json({ workflows: {} }));
          case "/api/settings":
            return Promise.resolve(
              json({
                settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true },
              }),
            );
          case "/api/repo":
            return Promise.resolve(json({ name: "zelio", indexing: false, index: null }));
          case "/api/setup": {
            if (init?.method === "PUT")
              saved.push(
                JSON.parse(String(init.body)) as { plannerModel: string; developerModel: string },
              );
            return Promise.resolve(
              json({
                setup: {
                  version: 1,
                  harness,
                  model: "",
                  plannerModel: saved.at(-1)?.plannerModel ?? "",
                  developerModel: saved.at(-1)?.developerModel ?? "",
                  effectiveHarness: harness,
                  effectiveDeveloperModel: saved.at(-1)?.developerModel ?? "",
                  modelChosen: setupComplete || saved.length > 0,
                  completedAt: null,
                },
              }),
            );
          }
          case "/api/profiles/developer": {
            profileUpdates.push(JSON.parse(String(init?.body)));
            return Promise.resolve(
              json({
                profile: {
                  name: "developer",
                  harness: "",
                  model: "",
                  thinking: "low",
                  touchesRepo: true,
                  extraPrompt: "",
                },
              }),
            );
          }
          case "/api/agent-models":
            return Promise.resolve(json({ harness, models: error ? [] : models, error }));
          default:
            return Promise.reject(new Error(`Unexpected API request: ${path}`));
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
    vi.unstubAllGlobals();
  });

  async function open() {
    await act(async () => root.render(createElement(App)));
    await vi.waitFor(() => expect(document.querySelector("[data-first-run-model]")).toBeNull());
  }

  it("does not block the board when model choice is unfinished", async () => {
    await open();
    expect(document.querySelector("[data-first-run-model]")).toBeNull();
    expect(saved).toEqual([]);
  });

  it("opens Edit Agent through the board's In Progress menu", async () => {
    setupComplete = true;
    await act(async () => root.render(createElement(App)));
    const menuButton = await vi.waitFor(
      () => {
        const button = document.querySelector<HTMLButtonElement>(
          'button[aria-label="In Progress options"]',
        );
        expect(button).not.toBeNull();
        return button!;
      },
      { timeout: 15_000 },
    );
    await act(async () => menuButton.click());
    const agent = await vi.waitFor(
      () => {
        const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (entry) => entry.textContent?.trim() === "Agent",
        );
        expect(item).toBeDefined();
        return item!;
      },
      { timeout: 15_000 },
    );
    await act(async () => agent.click());
    await vi.waitFor(
      () => expect(document.querySelector('[data-agent-editor="developer"]')).not.toBeNull(),
      { timeout: 15_000 },
    );
    expect(document.querySelector('[aria-label="developer model"]')).not.toBeNull();
  });

  it("keeps inherited agent fields empty when setup has no model choice", async () => {
    setupComplete = true;
    await open();

    const menuButton = await vi.waitFor(
      () => {
        const button = document.querySelector<HTMLButtonElement>(
          'button[aria-label="In Progress options"]',
        );
        expect(button).not.toBeNull();
        return button!;
      },
      { timeout: 15_000 },
    );
    await act(async () => menuButton.click());
    const agent = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === "Agent",
    )!;
    await act(async () => agent.click());
    await vi.waitFor(() =>
      expect(document.querySelector('[data-agent-editor="developer"]')).not.toBeNull(),
    );

    expect(
      document.querySelector<HTMLSelectElement>('select[aria-label="developer harness"]')?.value,
    ).toBe("__default__");
    expect(
      document.querySelector<HTMLSelectElement>('select[aria-label="developer model"]')?.value,
    ).toBe("");

    const saveAgent = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Save agent",
    )!;
    await act(async () => saveAgent.click());
    expect(profileUpdates).toEqual([{ model: "", harness: "", thinking: "low" }]);
  });
});
