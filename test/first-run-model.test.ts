// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/web/App.js";
import { modelBrand } from "../src/web/components/brand-icons.js";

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
  let profileUpdates: { role: string | undefined; body: unknown }[];
  let inheritedModel: string;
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
    inheritedModel = "";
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
                tickets: [
                  {
                    id: "ticket-1",
                    title: "Running ticket",
                    state: "in_progress",
                    repo: "zelio",
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                  },
                ],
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
                  {
                    name: "reviewer",
                    harness: "",
                    model: "",
                    thinking: "low",
                    touchesRepo: false,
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
                  developerModel: saved.at(-1)?.developerModel ?? inheritedModel,
                  effectiveHarness: harness,
                  effectiveDeveloperModel: saved.at(-1)?.developerModel ?? inheritedModel,
                  modelChosen: setupComplete || saved.length > 0,
                  completedAt: null,
                },
              }),
            );
          }
          case "/api/profiles/developer":
          case "/api/profiles/reviewer": {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            profileUpdates.push({ role: path.split("/").at(-1), body });
            return Promise.resolve(
              json({
                profile: {
                  name: path.split("/").at(-1),
                  harness: "",
                  model: body.model as string,
                  thinking: body.thinking as string,
                  touchesRepo: path.endsWith("developer"),
                  extraPrompt: body.extraPrompt as string,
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
    await vi.waitFor(() => expect(document.querySelector("[data-first-run-model]")).toBeNull(), {
      timeout: 15_000,
    });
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
          (entry) => entry.textContent?.trim() === "Edit agents",
        );
        expect(item).toBeDefined();
        return item!;
      },
      { timeout: 15_000 },
    );
    await act(async () => agent.click());
    await vi.waitFor(() => expect(document.querySelector("[data-agents-editor]")).not.toBeNull(), {
      timeout: 15_000,
    });
    expect(document.querySelector('[aria-label="developer model"]')).not.toBeNull();
  });

  it("edits and saves both roles from the In Progress menu", async () => {
    setupComplete = true;
    inheritedModel = "openai/gpt-setup";
    await open();
    const menuButton = await vi.waitFor(
      () => document.querySelector<HTMLButtonElement>('button[aria-label="In Progress options"]')!,
      { timeout: 15_000 },
    );
    await act(async () => menuButton.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent?.trim() === "Edit agents",
    )!;
    await act(async () => item.click());
    await vi.waitFor(() => expect(document.querySelector("[data-agents-editor]")).not.toBeNull(), {
      timeout: 15_000,
    });
    for (const role of ["developer", "reviewer"]) {
      expect(document.querySelector(`[data-agent-card="${role}"]`)?.textContent).toContain(
        "gpt-setup",
      );
      if (role === "developer") {
        const field = document.querySelector<HTMLButtonElement>(
          `button[aria-label="${role} thinking medium"]`,
        )!;
        await act(async () => field.click());
      }
    }
    const reviewerEffort = document.querySelector<HTMLSelectElement>(
      'select[aria-label="reviewer advanced thinking"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(
        reviewerEffort,
        "xhigh",
      );
      reviewerEffort.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const developerCard = document.querySelector<HTMLElement>('[data-agent-card="developer"]')!;
    const harnessIcon = developerCard.querySelector(
      '[data-run-harness="codex"] [data-brand="codex"]',
    )!;
    expect(harnessIcon.getAttribute("data-brand")).toBe("codex");
    expect(
      developerCard.querySelector('[data-run-harness="codex"] [data-brand="openai"]'),
    ).not.toBeNull();
    for (const image of document.querySelectorAll<HTMLImageElement>(
      "[data-agents-editor] img[data-brand]",
    )) {
      expect(image.getAttribute("src")).toMatch(/^(data:image\/|\/.*assets\/)/);
    }
    const harnessSelect = developerCard.querySelector<HTMLSelectElement>(
      'select[aria-label="developer harness"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(
        harnessSelect,
        "claude",
      );
      harnessSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const changedIcon = developerCard.querySelector(
      '[data-run-harness="claude"] [data-brand="claude"]',
    )!;
    expect(changedIcon.getAttribute("data-brand")).toBe("claude");
    expect(developerCard.textContent).toContain("Claude Code");
    const save = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Save changes",
    )!;
    await act(async () => save.click());
    await vi.waitFor(() => expect(profileUpdates).toHaveLength(2), { timeout: 15_000 });
    expect(profileUpdates).toEqual([
      {
        role: "developer",
        body: { model: "", harness: "claude", thinking: "medium", extraPrompt: "" },
      },
      { role: "reviewer", body: { model: "", harness: "", thinking: "xhigh", extraPrompt: "" } },
    ]);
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
      (item) => item.textContent?.trim() === "Edit agents",
    )!;
    await act(async () => agent.click());
    await vi.waitFor(() => expect(document.querySelector("[data-agents-editor]")).not.toBeNull(), {
      timeout: 15_000,
    });

    expect(
      document.querySelector<HTMLSelectElement>('select[aria-label="developer harness"]')?.value,
    ).toBe("__default__");
    expect(
      document.querySelector<HTMLSelectElement>('select[aria-label="developer model"]')?.value,
    ).toBe("");

    const saveAgent = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Save changes",
    )!;
    await act(async () => saveAgent.click());
    expect(profileUpdates).toEqual([]);
  });
});

describe("provider logos for resolved model ids", () => {
  it("uses model identity independently of the selected harness", () => {
    expect(modelBrand("gpt-6.1-terra")).toBe("openai");
    expect(modelBrand("openai/gpt-6.1-terra")).toBe("openai");
    expect(modelBrand("anthropic/claude-sonnet-4")).toBe("claude");
    expect(modelBrand("google/gemini-2.5-pro")).toBe("gemini");
    expect(modelBrand("custom-model")).toBeNull();
  });
});
