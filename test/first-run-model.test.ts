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
  let holdDiscovery: boolean;
  let finishDiscovery: ((response: Response) => void) | undefined;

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
    holdDiscovery = false;
    finishDiscovery = undefined;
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
            if (holdDiscovery)
              return new Promise<Response>((resolve) => {
                finishDiscovery = resolve;
              });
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
    await vi.waitFor(
      () => expect(document.querySelector("[data-first-run-model]")).not.toBeNull(),
      { timeout: 15_000 },
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain(error ?? models[0]), {
      timeout: 15_000,
    });
  }

  it("keeps both labeled model slots visible while discovery is pending, then saves", async () => {
    holdDiscovery = true;
    await act(async () => root.render(createElement(App)));
    const dialog = await vi.waitFor(
      () => {
        const found = document.querySelector<HTMLElement>("[data-first-run-model]");
        expect(found).not.toBeNull();
        return found!;
      },
      { timeout: 15_000 },
    );
    expect(dialog.textContent).toContain("Planner model");
    expect(dialog.textContent).toContain("Developer model");
    expect(dialog.querySelector('[aria-label="Planner model loading"]')).not.toBeNull();
    expect(dialog.querySelector('[aria-label="Developer model loading"]')).not.toBeNull();
    const saveButton = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Save",
    )!;
    expect(saveButton.disabled).toBe(true);

    await act(async () => {
      finishDiscovery!(json({ harness: "codex", models: ["gpt-test"], error: null }));
    });
    await vi.waitFor(() =>
      expect(dialog.querySelector('[aria-label="Planner model"]')).not.toBeNull(),
    );
    expect(dialog.querySelector('[aria-label="Developer model"]')).not.toBeNull();
    expect(saveButton.disabled).toBe(false);
    await act(async () => saveButton.click());
    expect(saved).toEqual([{ plannerModel: "gpt-test", developerModel: "gpt-test" }]);
    expect(document.querySelector("[data-first-run-model]")).toBeNull();
  });

  it.each([
    { harness: "codex", models: ["gpt-test", "gpt-other"] },
    {
      harness: "pi",
      models: ["deepseek/deepseek-flash", "deepseek/deepseek-v4-pro", "google/gemini-2.5-pro"],
    },
  ])("saves full model IDs from $harness and closes the required dialog", async (catalog) => {
    harness = catalog.harness;
    models = catalog.models;
    await open();
    const dialog = document.querySelector("[data-first-run-model]")!;
    expect(dialog.textContent).toContain("Choose models");
    expect(dialog.querySelector("[aria-label='Close']")).toBeNull();
    expect(dialog.querySelector('[aria-label="Planner model"]')?.textContent).toContain(
      "Harness default",
    );
    expect(dialog.querySelector('[aria-label="Developer model"]')?.textContent).toContain(
      "Harness default",
    );
    const planner = dialog.querySelector<HTMLSelectElement>('[aria-label="Planner model"]')!;
    expect([...planner.options].map((option) => option.value)).toEqual(["", ...models]);
    const developer = dialog.querySelector<HTMLSelectElement>('[aria-label="Developer model"]')!;
    await act(async () => {
      planner.value = models.at(-1)!;
      planner.dispatchEvent(new Event("change", { bubbles: true }));
      developer.value = models[1]!;
      developer.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const button = Array.from(dialog.querySelectorAll("button")).find(
      (element) => element.textContent === "Save",
    )!;
    await act(async () => button.click());
    expect(saved).toEqual([{ plannerModel: models.at(-1), developerModel: models[1] }]);
    expect(document.querySelector("[data-first-run-model]")).toBeNull();
  });

  it("saves a custom planner model and the developer harness default when discovery fails", async () => {
    error = "not available";
    await open();
    const dialog = document.querySelector("[data-first-run-model]")!;
    expect(dialog.querySelector('[aria-label="Developer model id"]')).not.toBeNull();
    const planner = dialog.querySelector<HTMLInputElement>('[aria-label="Model id"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        planner,
        "custom-planner",
      );
      planner.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const button = Array.from(dialog.querySelectorAll("button")).find(
      (element) => element.textContent === "Save",
    )!;
    await act(async () => button.click());
    expect(saved).toEqual([{ plannerModel: "custom-planner", developerModel: "" }]);
    expect(document.querySelector("[data-first-run-model]")).toBeNull();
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

  it("shows setup defaults in the In Progress editor and leaves inherited fields empty on save", async () => {
    await open();
    const dialog = document.querySelector("[data-first-run-model]")!;
    const developerModel = dialog.querySelector<HTMLSelectElement>(
      '[aria-label="Developer model"]',
    )!;
    await act(async () => {
      developerModel.value = "gpt-other";
      developerModel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const firstRunSave = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Save",
    )!;
    await act(async () => firstRunSave.click());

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
    ).toBe("__setup_default__");
    expect(
      document.querySelector<HTMLSelectElement>('select[aria-label="developer model"]')?.options[0]
        ?.textContent,
    ).toContain("Use setup default");

    const saveAgent = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Save agent",
    )!;
    await act(async () => saveAgent.click());
    expect(profileUpdates).toEqual([{ model: "", harness: "", thinking: "low" }]);
  });
});
