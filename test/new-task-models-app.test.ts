// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const card = {
  id: "c1",
  title: "Rework the scheduler lock",
  goal: "Two runs never write the same worktree.",
  out_of_scope: "The allocator's ceiling.",
  acceptance: "Starting two runs on one ticket leaves one running and one refused.",
  likely_files: ["src/run/manager.ts"],
  verify: [{ label: "manager test", command: "pnpm test test/manager.test.ts" }],
  context: [],
  rationale: "",
  assumed: [],
  decided: [],
  thinking: "high",
  model: "codex-big",
};

/**
 * The dialog's model and effort choices, reached the way a person reaches
 * them: render App, press `n`, use the chips. Stubs stop at `/api/*`.
 */
describe("New Task model and effort through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let intents: Array<Record<string, unknown>>;
  let created: Array<Record<string, unknown>>;
  let turns: Array<Record<string, unknown>>;
  let listed: string[];
  let developerModel: string;
  let setup: Record<string, unknown>;
  let boardSettings: Record<string, unknown>;
  let settingWrites: Array<Record<string, unknown>>;
  let failSettingWrite = false;
  let repoHome: { name: string; root: string } | null;
  let addedRepos: Array<{ name: string; root: string; added_at: string }>;
  let pendingModels: Promise<Response> | null;
  let harnessDefaults: Record<string, string | null>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    intents = [];
    created = [];
    turns = [];
    listed = [];
    settingWrites = [];
    failSettingWrite = false;
    developerModel = "";
    repoHome = { name: "zelio", root: "/repo" };
    addedRepos = [];
    pendingModels = null;
    // Codex names its default; Pi's settings name none, so it stays the harness's choice.
    harnessDefaults = { codex: "codex-small" };
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    setup = { harness: "codex", effectiveHarness: "codex", completedAt: null };
    boardSettings = {
      maxAgents: 2,
      plannerThinking: "high",
      testsFirstEnabled: true,
      plannerChoiceEnabled: true,
      plannerHarness: "codex",
      plannerModel: "codex-small",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), window.location.href);
        const path = url.pathname;
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (path === "/api/settings" && init?.method === "PUT") {
          settingWrites.push(body);
          if (failSettingWrite) return new Response("failed", { status: 500 });
          Object.assign(boardSettings, body);
          return json({ settings: boardSettings });
        }
        if (path === "/api/orchestrator/intent") {
          intents.push(body);
          return json({
            conversation: {
              id: "s1",
              messages: [],
              plan: { reply: "Here it is.", questions: [], cards: [card] },
            },
          });
        }
        if (path === "/api/orchestrator/messages") {
          turns.push(body);
          return json({
            conversation: {
              id: "s1",
              messages: [],
              plan: { reply: "Revised.", questions: [], cards: [card] },
            },
          });
        }
        if (path === "/api/tickets" && init?.method === "POST") {
          created.push(body);
          return json({ ticket: { ...body, id: "T-1", state: "proposed" } }, 201);
        }
        if (path === "/api/tickets/T-1/confirm") return json({ ticket: { id: "T-1" } });
        switch (path) {
          case "/api/agent-models": {
            const harness = url.searchParams.get("harness") ?? "";
            listed.push(harness);
            if (harness === "codex" && pendingModels) return pendingModels;
            const models =
              harness === "pi"
                ? ["pi-fast", "pi-deep"]
                : harness === "claude"
                  ? []
                  : ["codex-small", "codex-big"];
            return json({
              harness,
              models,
              error: null,
              defaultModel: harnessDefaults[harness] ?? null,
            });
          }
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
            return json({
              profiles: [
                {
                  name: "developer",
                  harness: "",
                  model: developerModel,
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
            return json({ settings: boardSettings });
          case "/api/repo":
            return json({ name: "zelio", indexing: false, index: null });
          case "/api/repos":
            return json({ home: repoHome, repos: addedRepos });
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
            return json({ setup });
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

  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector);
  const click = (element: Element) =>
    act(() => {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
  const row = (model: string) =>
    document.querySelector<HTMLElement>(`[role="menuitemradio"][data-model="${model}"]`);
  const press = (element: Element) =>
    act(() => {
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
        element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      }
    });
  const chip = () => button('button[aria-label^="Planner:"]');
  const entry = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.startsWith(name),
    );
  /** Opens the one planner menu, then the named entry's submenu. */
  const openEntry = async (name: string) => {
    if (chip()?.getAttribute("aria-expanded") !== "true") press(chip()!);
    await vi.waitFor(() => expect(entry(name)).toBeTruthy(), { timeout: 15_000 });
    press(entry(name)!);
  };
  const closeMenu = async () => {
    press(chip()!);
    await vi.waitFor(() => expect(chip()?.getAttribute("aria-expanded")).not.toBe("true"), {
      timeout: 15_000,
    });
  };
  const choose = async (name: string, selector: string) => {
    await openEntry(name);
    await vi.waitFor(() => expect(document.querySelector(selector)).toBeTruthy(), {
      timeout: 15_000,
    });
    press(document.querySelector(selector)!);
    await closeMenu();
  };
  const pickHarness = (id: string) =>
    choose("Harness", `[role="menuitemradio"][data-harness="${id}"]`);
  const pickModel = (id: string) => choose("Model", `[role="menuitemradio"][data-model="${id}"]`);
  const effort = () => button('button[aria-label^="Planner effort:"]');
  /** Moves an open effort slider to a level, the way a drag or an arrow key does. */
  const slideTo = (level: string) => {
    const input = document.querySelector<HTMLInputElement>('input[type="range"]')!;
    const index = input.dataset.levels!.split(",").indexOf(level);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(input, String(index));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  /** Opens the effort slider beside the chip, picks a level, and closes it again. */
  const chooseEffort = async (level: string) => {
    press(effort()!);
    await vi.waitFor(() => expect(document.querySelector('input[type="range"]')).toBeTruthy(), {
      timeout: 15_000,
    });
    slideTo(level);
    press(effort()!);
    await vi.waitFor(() => expect(effort()?.getAttribute("aria-expanded")).toBe("false"), {
      timeout: 15_000,
    });
  };

  const primary = () => document.querySelector<HTMLButtonElement>("[data-start-split] button")!;
  const skip = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Skip planning"]')!;
  const typeTask = (text: string) => {
    const field = document.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  const open = async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("To Do"), { timeout: 15_000 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    // The chip starts on the saved planner model, and the list is the harness's.
    await vi.waitFor(
      () => expect(button('button[aria-label="Planner: Codex, codex-small model"]')).toBeTruthy(),
      { timeout: 15_000 },
    );
    await vi.waitFor(() => expect(listed).toContain("codex"), { timeout: 15_000 });
  };

  const describeTask = async (text: string) => {
    const field = document.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    // The card's run line: the picker, or the note when planner choice is off.
    await vi.waitFor(
      () =>
        expect(
          document.querySelector('[data-testid="card-run"], [data-testid="card-run-note"]'),
        ).toBeTruthy(),
      {
        timeout: 15_000,
      },
    );
  };

  it("sends the planner model picked in the footer and remembers it", async () => {
    await open();
    // One chip, and no separate harness select beside it.
    expect(document.querySelector('select[aria-label="Planner harness"]')).toBeNull();
    press(chip()!);
    await vi.waitFor(() => expect(entry("Harness")).toBeTruthy(), { timeout: 15_000 });
    expect(entry("Harness")?.textContent).toContain("Codex");
    expect(entry("Model")?.textContent).toContain("codex-small");
    // Effort is its own control beside the chip, not an entry in its menu.
    expect(entry("Effort")).toBeUndefined();
    expect(effort()?.textContent).toContain("High");
    await pickModel("codex-big");
    expect(chip()?.textContent).toContain("codex-big");

    await describeTask("Rework the lock");

    expect(intents).toEqual([expect.objectContaining({ model: "codex-big", thinking: "high" })]);
    // Leaving the harness selector alone sends no change of harness.
    expect(intents[0]).toMatchObject({ harness: "codex" });
    expect(settingWrites).toContainEqual({ plannerHarness: "codex", plannerModel: "codex-big" });
  });

  it("sends the effort picked on the slider and shows it on the effort chip", async () => {
    await open();
    await chooseEffort("low");
    expect(effort()?.getAttribute("aria-label")).toBe("Planner effort: Low");

    await describeTask("Rework the lock");

    expect(intents).toEqual([expect.objectContaining({ thinking: "low" })]);
  });

  it("remembers the effort picked after the empty dialog closes and reopens", async () => {
    await open();
    await chooseEffort("low");
    await vi.waitFor(() => expect(settingWrites).toContainEqual({ plannerThinking: "low" }), {
      timeout: 15_000,
    });

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await vi.waitFor(() => expect(chip()).toBeNull(), { timeout: 15_000 });

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    await vi.waitFor(
      () => expect(effort()?.getAttribute("aria-label")).toBe("Planner effort: Low"),
      { timeout: 15_000 },
    );

    await describeTask("Rework the lock");
    expect(intents).toEqual([expect.objectContaining({ thinking: "low" })]);
  });

  it("opens with the saved effort after a reload", async () => {
    await open();
    await chooseEffort("low");
    await vi.waitFor(() => expect(boardSettings.plannerThinking).toBe("low"), { timeout: 15_000 });

    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("To Do"), { timeout: 15_000 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    await vi.waitFor(
      () => expect(effort()?.getAttribute("aria-label")).toBe("Planner effort: Low"),
      { timeout: 15_000 },
    );
  });

  it("follows an effort changed on the Settings page after a New task pick", async () => {
    await open();
    await chooseEffort("low");
    await vi.waitFor(() => expect(settingWrites).toContainEqual({ plannerThinking: "low" }), {
      timeout: 15_000,
    });
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await vi.waitFor(() => expect(chip()).toBeNull(), { timeout: 15_000 });

    window.location.hash = "#/settings";
    await vi.waitFor(
      () => expect(document.querySelector('select[aria-label="Planner thinking"]')).toBeTruthy(),
      { timeout: 15_000 },
    );
    const select = document.querySelector<HTMLSelectElement>(
      'select[aria-label="Planner thinking"]',
    )!;
    act(() => {
      select.value = "max";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await vi.waitFor(() => expect(settingWrites).toContainEqual({ plannerThinking: "max" }), {
      timeout: 15_000,
    });

    window.location.hash = "#/board";
    await vi.waitFor(() => expect(container.textContent).toContain("To Do"), { timeout: 15_000 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    await vi.waitFor(
      () => expect(effort()?.getAttribute("aria-label")).toBe("Planner effort: Max"),
      { timeout: 15_000 },
    );
  });

  it("shows the save error and keeps the picked effort when the board refuses it", async () => {
    await open();
    failSettingWrite = true;
    await chooseEffort("low");
    await vi.waitFor(
      () => expect(container.textContent).toContain("could not save settings (500)"),
      {
        timeout: 15_000,
      },
    );
    expect(effort()?.getAttribute("aria-label")).toBe("Planner effort: Low");
  });

  it("shows the Codex logo right before the harness name on the chip", async () => {
    await open();

    const icon = chip()!.firstElementChild!;
    expect(icon.getAttribute("data-brand")).toBe("codex");
    expect(icon.nextElementSibling?.textContent).toBe("Codex");
    expect(chip()?.getAttribute("aria-label")).toBe("Planner: Codex, codex-small model");
  });

  it("swaps the chip's logo and name for Claude's, keeping the model and effort", async () => {
    await open();
    await pickHarness("claude");

    const icon = chip()!.firstElementChild!;
    expect(icon.getAttribute("data-brand")).toBe("claude");
    expect(chip()!.querySelector('[data-brand="codex"]')).toBeNull();
    expect(icon.nextElementSibling?.textContent).toBe("Claude Code");
    expect(chip()?.textContent).toContain("Harness choice");
    expect(effort()?.textContent).toContain("High");
  });

  it("shows the generic code icon and the name for a harness with no logo", async () => {
    setup.harness = "aider";
    setup.effectiveHarness = "aider";
    boardSettings.plannerHarness = "aider";
    boardSettings.plannerModel = "";
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("To Do"), { timeout: 15_000 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    await vi.waitFor(
      () =>
        expect(
          button('button[aria-label="Planner: aider, harness\'s choice of model"]'),
        ).toBeTruthy(),
      { timeout: 15_000 },
    );

    const icon = chip()!.firstElementChild!;
    expect(icon.tagName.toLowerCase()).toBe("svg");
    expect(chip()!.querySelector("img")).toBeNull();
    expect(icon.nextElementSibling?.textContent).toBe("aider");
  });

  it("shows loading until the planner model list arrives", async () => {
    let finish!: (response: Response) => void;
    pendingModels = new Promise((resolve) => {
      finish = resolve;
    });
    await open();
    await openEntry("Model");
    expect(document.body.textContent).toContain("Loading models…");
    expect(document.body.textContent).not.toContain("No models available from this harness.");

    await act(async () => finish(json({ harness: "codex", models: ["codex-big"], error: null })));
    await vi.waitFor(() => expect(row("codex-big")).toBeTruthy(), { timeout: 15_000 });
    expect(document.body.textContent).not.toContain("Loading models…");
  });

  it("says so when the harness lists no models", async () => {
    await open();
    await pickHarness("claude");
    await openEntry("Model");
    await vi.waitFor(
      () => expect(document.body.textContent).toContain("No models available from this harness."),
      { timeout: 15_000 },
    );
  });

  it("filters the models to the picked harness, returns the chip to its default, and plans on that harness", async () => {
    await open();
    await pickHarness("pi");

    // A model belongs to one harness, so the chip is back on the harness default.
    await vi.waitFor(
      () =>
        expect(button('button[aria-label="Planner: Pi, harness\'s choice of model"]')).toBeTruthy(),
      { timeout: 15_000 },
    );
    await openEntry("Model");
    await vi.waitFor(() => expect(row("pi-deep")).toBeTruthy(), { timeout: 15_000 });
    expect(row("codex-big")).toBeNull();
    press(row("pi-deep")!);
    await closeMenu();

    await describeTask("Rework the lock");

    expect(intents).toEqual([
      expect.objectContaining({ harness: "pi", model: "pi-deep", thinking: "high" }),
    ]);
  });

  it("plans on OpenCode when it is picked as the planner harness", async () => {
    await open();
    await pickHarness("opencode");
    await vi.waitFor(
      () =>
        expect(
          button('button[aria-label="Planner: OpenCode, harness\'s choice of model"]'),
        ).toBeTruthy(),
      { timeout: 15_000 },
    );
    expect(chip()!.querySelector('[data-brand="opencode"]')).not.toBeNull();

    await describeTask("Rework the lock");

    expect(intents).toEqual([expect.objectContaining({ harness: "opencode" })]);
  });

  it("saves capture choices before close and restores them after an App remount", async () => {
    await open();
    await pickHarness("pi");
    await pickModel("pi-deep");
    click(button('button[aria-label="Close new task"]')!);
    await vi.waitFor(() => expect(chip()).toBeNull(), { timeout: 15_000 });
    expect(settingWrites).toContainEqual({ plannerHarness: "pi", plannerModel: "pi-deep" });
    expect(boardSettings).toMatchObject({ plannerHarness: "pi", plannerModel: "pi-deep" });

    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("To Do"), {
      timeout: 15_000,
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    await vi.waitFor(
      () => expect(button('button[aria-label="Planner: Pi, pi-deep model"]')).toBeTruthy(),
      { timeout: 15_000 },
    );
    await describeTask("Rework the lock");

    expect(intents).toEqual([
      expect.objectContaining({ harness: "pi", model: "pi-deep", thinking: "high" }),
    ]);

    click(button('button[aria-label="Add a comment to the draft"]')!);
    const comment = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment on the draft"]',
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(comment, "Keep the lock local");
      comment.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      comment
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(turns).toHaveLength(1), { timeout: 15_000 });
    expect(turns[0]).toMatchObject({ harness: "pi", model: "pi-deep" });
  });

  it("shows the harness default, not the board's Pi model, when switching back after reopening", async () => {
    await open();
    await pickHarness("pi");
    await pickModel("pi-deep");
    click(button('button[aria-label="Close new task"]')!);
    await vi.waitFor(() => expect(chip()).toBeNull(), { timeout: 15_000 });

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    await vi.waitFor(
      () => expect(button('button[aria-label="Planner: Pi, pi-deep model"]')).toBeTruthy(),
      { timeout: 15_000 },
    );
    await pickHarness("codex");
    // The board's saved model belongs to Pi, so Codex starts on its default,
    // named for what it is.
    expect(chip()?.getAttribute("aria-label")).toBe("Planner: Codex, codex-small model");
    await describeTask("Rework the lock");

    expect(intents).toEqual([expect.objectContaining({ thinking: "high" })]);
    expect(intents[0]).toMatchObject({ harness: "codex" });
    expect(intents[0]?.model ?? "").toBe("");
  });

  it("sends the picked harness and model with a rework comment on the draft", async () => {
    await open();
    await pickHarness("pi");
    await pickModel("pi-deep");
    await describeTask("Rework the lock");

    click(button('button[aria-label="Add a comment to the draft"]')!);
    const comment = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment on the draft"]',
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(comment, "Shorter goal");
      comment.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      comment
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    await vi.waitFor(() => expect(turns).toHaveLength(1), { timeout: 15_000 });
    expect(turns[0]).toMatchObject({ harness: "pi", model: "pi-deep" });
    expect(String(turns[0]!.text)).toContain("Comment: Shorter goal");
  });

  it("shows Plan and the skip lightning disabled until there is a description", async () => {
    await open();

    expect(primary().textContent).toBe("Plan");
    expect(primary().disabled).toBe(true);
    expect(skip().disabled).toBe(true);
    typeTask("Rework the lock");
    expect(primary().disabled).toBe(false);
    expect(skip().disabled).toBe(false);
    typeTask("");
    expect(primary().disabled).toBe(true);
    expect(skip().disabled).toBe(true);
    typeTask("   ");
    expect(primary().disabled).toBe(true);
    expect(skip().disabled).toBe(true);
    expect(intents).toEqual([]);
    expect(created).toEqual([]);
  });

  it("puts the start split button at the footer's right edge, outside the scrolling strip", async () => {
    await open();

    const split = document.querySelector<HTMLElement>("[data-start-split]")!;
    const footer = split.closest("footer")!;
    expect(footer.lastElementChild).toBe(split);
    expect(split.closest(".overflow-x-auto")).toBeNull();
    expect(footer.querySelector('button[aria-label^="Planner:"]')).toBeTruthy();
  });

  it("starts planning from the Plan button", async () => {
    await open();
    typeTask("Rework the lock");

    click(primary());

    await vi.waitFor(() => expect(intents).toHaveLength(1), { timeout: 15_000 });
    expect(intents[0]).toMatchObject({ model: "codex-small", thinking: "high" });
    await vi.waitFor(
      () => expect(document.querySelector('[data-testid="card-run"]')).toBeTruthy(),
      { timeout: 15_000 },
    );
    expect(created).toEqual([]);
  });

  it("shows a lightning beside Plan with a skip tooltip, and files it as a quick ticket", async () => {
    repoHome = null;
    addedRepos = [{ name: "api", root: "/work/api", added_at: "2026-11-01T00:00:00.000Z" }];
    await open();
    typeTask("Rework the lock");

    expect(document.querySelector('[data-start-split] [aria-haspopup="menu"]')).toBeNull();
    expect(primary().textContent).toBe("Plan");
    expect(skip().title).toBe("Skip planning");
    expect(skip().querySelector("svg")).toBeTruthy();

    click(skip());

    await vi.waitFor(() => expect(created).toHaveLength(1), { timeout: 15_000 });
    expect(created[0]).toMatchObject({ title: "Rework the lock", quick: true });
    expect(created[0]).toMatchObject({ board: "api" });
    expect(intents).toEqual([]);
  });

  const note = () => document.querySelector<HTMLElement>('[data-testid="card-run-note"]');

  it("notes the developer agent's run on a card with planner choice off, and creates the ticket with no pick", async () => {
    developerModel = "codex-small";
    boardSettings.plannerChoiceEnabled = false;
    await open();
    await describeTask("Rework the lock");

    // No per-card picker: the note names the developer agent's harness and model.
    expect(document.querySelector('[data-testid="card-run"]')).toBeNull();
    await vi.waitFor(() => expect(note()?.textContent).toContain("Codex · codex-small · low"), {
      timeout: 15_000,
    });

    const confirm = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Confirm",
    )!;
    await act(async () => {
      confirm.click();
    });
    await vi.waitFor(() => expect(created).toHaveLength(1), { timeout: 15_000 });
    expect(created[0]).toMatchObject({ title: card.title });
    // The planner's picks on the card (codex-big, high effort) do not reach the ticket.
    expect(created[0]).not.toHaveProperty("developer_harness");
    expect(created[0]).not.toHaveProperty("model");
    expect(created[0]).not.toHaveProperty("thinking");
  });

  it("lets the person choose a different developer harness without changing the planner", async () => {
    await open();
    await describeTask("Rework the lock");
    const runChip = () => button('button[aria-label^="Run:"]')!;
    press(runChip());
    await vi.waitFor(() => expect(entry("Harness")).toBeTruthy(), { timeout: 15_000 });
    press(entry("Harness")!);
    await vi.waitFor(
      () =>
        expect(document.querySelector('[role="menuitemradio"][data-harness="pi"]')).toBeTruthy(),
      { timeout: 15_000 },
    );
    press(document.querySelector('[role="menuitemradio"][data-harness="pi"]')!);
    await vi.waitFor(() => expect(listed).toContain("pi"), { timeout: 15_000 });
    expect(runChip().getAttribute("aria-label")).toContain("Run: Pi");
    expect(runChip().getAttribute("aria-label")).toContain("Pi, harness's choice of model");
    expect(runChip().textContent).toContain("Harness choice");
    if (runChip().getAttribute("aria-expanded") === "true") press(runChip());
    expect(intents[0]).toMatchObject({ harness: "codex" });
    const confirm = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Confirm",
    )!;
    await act(async () => confirm.click());
    await vi.waitFor(() => expect(created).toHaveLength(1), { timeout: 15_000 });
    expect(created[0]).toMatchObject({ developer_harness: "pi" });
    expect(created[0]?.model).toBeUndefined();
  });

  it("picks the card's run effort on its own slider and creates the ticket with it", async () => {
    await open();
    await describeTask("Rework the lock");
    const runEffort = () => button('button[aria-label^="Run effort:"]')!;
    // The run chip names the harness and model only; effort sits beside it.
    expect(button('button[aria-label^="Run:"]')?.getAttribute("aria-label")).not.toContain(
      "effort",
    );

    press(runEffort());
    await vi.waitFor(() => expect(document.querySelector('input[type="range"]')).toBeTruthy(), {
      timeout: 15_000,
    });
    slideTo("max");
    await vi.waitFor(() => expect(runEffort().getAttribute("aria-label")).toBe("Run effort: Max"), {
      timeout: 15_000,
    });
    press(runEffort());

    const confirm = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Confirm",
    )!;
    await act(async () => confirm.click());
    await vi.waitFor(() => expect(created).toHaveLength(1), { timeout: 15_000 });
    expect(created[0]).toMatchObject({ thinking: "max" });
  });

  const modelRows = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"][data-model]')].map((item) =>
      item.textContent?.trim(),
    );

  it("names the harness default on first open and lists it once, without storing it", async () => {
    boardSettings.plannerModel = "";
    await open();
    expect(chip()?.textContent).toContain("codex-small");
    expect(chip()?.textContent).not.toContain("Default");

    await openEntry("Model");
    await vi.waitFor(() => expect(row("codex-big")).toBeTruthy(), { timeout: 15_000 });
    expect(entry("Model")?.textContent).toContain("codex-small");
    // The empty row carries the resolved name; the listed copy of it is gone.
    expect(modelRows()).toEqual(["codex-small", "codex-big"]);
    expect(row("codex-small")).toBeNull();
    expect(row("")?.getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).not.toMatch(/\bDefault\b/);
    await closeMenu();

    await describeTask("Rework the lock");
    // Still no override, so a later change to the harness default is followed.
    expect(intents[0]?.model ?? "").toBe("");
  });

  it("marks a saved model equal to the default as the one inherited row", async () => {
    await open();
    await openEntry("Model");
    await vi.waitFor(() => expect(row("codex-big")).toBeTruthy(), { timeout: 15_000 });
    expect(modelRows()).toEqual(["codex-small", "codex-big"]);
    expect(row("")?.getAttribute("aria-checked")).toBe("true");
  });

  it("names the developer agent's resolved model in the note, not the planner's", async () => {
    developerModel = "codex-big";
    boardSettings.plannerChoiceEnabled = false;
    harnessDefaults = { codex: "codex-small" };
    await open();
    await describeTask("Rework the lock");
    await vi.waitFor(() => expect(note()?.textContent).toContain("Codex · codex-big"), {
      timeout: 15_000,
    });
    expect(note()?.textContent).not.toContain("codex-small");
    expect(document.body.textContent).not.toMatch(/\bDefault\b/);
  });

  it("names the harness's own default in the note when the profile sets no model", async () => {
    boardSettings.plannerChoiceEnabled = false;
    await open();
    await describeTask("Rework the lock");
    await vi.waitFor(() => expect(note()?.textContent).toContain("Codex · codex-small"), {
      timeout: 15_000,
    });
    expect(note()?.textContent).not.toContain("Default");
  });

  it("requires an explicit repo choice when the board has no home and several repos", async () => {
    repoHome = null;
    addedRepos = [
      { name: "api", root: "/work/api", added_at: "2026-11-01T00:00:00.000Z" },
      { name: "web", root: "/work/web", added_at: "2026-11-02T00:00:00.000Z" },
    ];
    await open();
    await describeTask("Rework the lock");

    const select = document.querySelector<HTMLSelectElement>(
      `select[aria-label="Repository for ${card.title}"]`,
    )!;
    expect(select.options[0]?.textContent).toBe("Choose a repository");
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    act(() => {
      setter?.call(select, "api");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const confirm = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Confirm",
    )!;
    await act(async () => confirm.click());

    await vi.waitFor(() => expect(created).toHaveLength(1), { timeout: 15_000 });
    expect(created[0]).toMatchObject({ title: card.title, board: "api" });
  });
});
