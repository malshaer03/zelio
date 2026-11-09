// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "../src/run/profiles.js";
import type { StageWorkflow } from "../src/run/workflow.js";
import { Column } from "../src/web/components/column.js";
import { COLUMNS } from "../src/web/components/columns.js";
import { AgentEditor, AgentsPage } from "../src/web/components/pages.js";
import type { createApi } from "../src/web/lib/api.js";

const workflow = (): StageWorkflow => ({
  checks: [{ label: "unit", command: "pnpm exec vitest run" }],
  allowTicketChecks: false,
  notes: "Small commits.",
  askFirst: [],
});

const developer = (over: Partial<AgentProfile> = {}): AgentProfile => ({
  name: "developer",
  model: "",
  harness: "",
  thinking: "low",
  touchesRepo: true,
  extraPrompt: "",
  ...over,
});

/** The two API calls the editor makes, against a stored developer row. */
function fakeApi(initial = developer()) {
  let stored = { ...initial };
  const updateProfile = vi.fn(async (name: string, patch: Partial<AgentProfile>) => {
    if (name !== stored.name) throw new Error("no such profile");
    stored = { ...stored, ...patch };
    return stored;
  });
  const api = {
    profiles: vi.fn(async () => [{ ...stored }]),
    agentModels: vi.fn(async (harness: string) => ({ harness, models: [], error: null })),
    updateProfile,
    resetProfiles: vi.fn(async () => [{ ...stored }]),
  };
  return {
    api: api as unknown as ReturnType<typeof createApi>,
    updateProfile,
    stored: () => stored,
  };
}

function input(label: string): HTMLInputElement {
  const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!field) throw new Error(`no ${label} input`);
  return field;
}

function select(label: string): HTMLSelectElement {
  const field = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  if (!field) throw new Error(`no ${label} select`);
  return field;
}

function type(field: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype =
    field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  act(() => {
    setter?.call(field, value);
    field.dispatchEvent(
      new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
}

const click = (element: Element) => {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

const clickAsync = async (element: Element) => {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

const options = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map((item) =>
    item.textContent?.trim(),
  );

const menuButton = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label} options"]`);

const card = () => document.querySelector<HTMLElement>('[data-agent-card="developer"]');
const editor = () => document.querySelector<HTMLElement>('[data-agent-editor="developer"]');
const saveButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Save agent",
  );
const errorLine = () => document.querySelector<HTMLElement>("[data-agent-error]");

describe("editing In Progress's agent from its column menu", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const renderColumn = (id: (typeof COLUMNS)[number]["id"], onEditAgent?: () => void) => {
    const column = COLUMNS.find((item) => item.id === id)!;
    act(() => {
      root.render(
        createElement(Column, {
          column,
          cards: [],
          runStatuses: {},
          comments: {},
          onSelect: () => undefined,
          onNewTask: () => undefined,
          onMove: () => undefined,
          workflow: workflow(),
          onEditWorkflow: () => undefined,
          onEditAgent,
        }),
      );
    });
  };

  it("lists Agent under Edit workflow on In Progress only", () => {
    const onEditAgent = vi.fn();
    renderColumn("in_progress", onEditAgent);

    click(menuButton("In Progress")!);
    expect(options()).toEqual(["Edit workflow", "Agent"]);

    const agent = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === "Agent",
    );
    if (!agent) throw new Error("no Agent item");
    click(agent);
    expect(onEditAgent).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("gives no other column an Agent item", () => {
    for (const id of ["todo", "blocked", "review", "done"] as const) {
      renderColumn(id, () => undefined);
      expect(menuButton(COLUMNS.find((column) => column.id === id)!.label)).toBeNull();
      expect(options()).toEqual([]);
    }
  });
});

describe("the developer agent editor", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const renderEditor = (
    profile: AgentProfile,
    api: ReturnType<typeof createApi>,
    onClose: () => void,
    defaults: { effectiveHarness?: string; effectiveModel?: string } = {},
  ) => {
    act(() => {
      root.render(
        createElement(AgentEditor, {
          api,
          profile,
          effectiveHarness: defaults.effectiveHarness ?? "pi",
          effectiveModel: defaults.effectiveModel ?? "",
          onSave: async (patch) => {
            const saved = await api.updateProfile(profile.name, patch);
            return saved;
          },
          onClose,
        }),
      );
    });
  };

  it("opens with the stored harness, model and thinking, and saves all three", async () => {
    const profile = developer({
      harness: "my-harness",
      model: "claude-sonnet-4",
      thinking: "high",
    });
    const { api, updateProfile, stored } = fakeApi(profile);
    const onClose = vi.fn();

    renderEditor(profile, api, onClose);

    expect(editor()).not.toBeNull();
    expect(input("developer custom harness").value).toBe("my-harness");
    expect(input("developer custom model").value).toBe("claude-sonnet-4");
    expect(select("developer thinking").value).toBe("high");

    type(input("developer custom harness"), "other-harness");
    type(input("developer custom model"), "claude-opus-4");
    type(select("developer thinking"), "max");
    await clickAsync(saveButton()!);

    expect(updateProfile).toHaveBeenCalledWith("developer", {
      harness: "other-harness",
      model: "claude-opus-4",
      thinking: "max",
    });
    expect(stored()).toMatchObject({
      harness: "other-harness",
      model: "claude-opus-4",
      thinking: "max",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("offers discovered models in a selector and saves the chosen id", async () => {
    const profile = developer({ harness: "codex", model: "" });
    const { api, updateProfile } = fakeApi(profile);
    vi.mocked(api.agentModels).mockResolvedValue({
      harness: "codex",
      models: ["gpt-fast", "gpt-smart"],
      error: null,
    });
    renderEditor(profile, api, vi.fn());
    const model = select("developer model");
    await vi.waitFor(
      () => expect([...model.options].map((option) => option.value)).toContain("gpt-smart"),
      {
        timeout: 15_000,
      },
    );
    type(model, "gpt-smart");
    await clickAsync(saveButton()!);
    expect(updateProfile).toHaveBeenCalledWith("developer", {
      harness: "codex",
      model: "gpt-smart",
      thinking: "low",
    });
  });

  it("shows inherited defaults without masking profile harness or model overrides", async () => {
    const inherited = developer();
    const { api } = fakeApi(inherited);
    renderEditor(inherited, api, vi.fn(), {
      effectiveHarness: "codex",
      effectiveModel: "gpt-setup",
    });
    expect(select("developer harness").value).toBe("__default__");
    expect(select("developer model").value).toBe("__setup_default__");
    await act(async () => {
      await vi.waitFor(() => expect(api.agentModels).toHaveBeenCalledWith("codex"), {
        timeout: 15_000,
      });
    });
    act(() => root.unmount());

    root = createRoot(container);
    const harnessOverride = developer({ harness: "pi" });
    const other = fakeApi(harnessOverride);
    renderEditor(harnessOverride, other.api, vi.fn(), {
      effectiveHarness: "codex",
      effectiveModel: "gpt-setup",
    });
    expect(select("developer harness").value).toBe("pi");
    expect(select("developer model").value).toBe("");
    await act(async () => {
      await vi.waitFor(() => expect(other.api.agentModels).toHaveBeenCalledWith("pi"), {
        timeout: 15_000,
      });
    });
    type(select("developer harness"), "__default__");
    expect(select("developer harness").value).toBe("__default__");
    await clickAsync(saveButton()!);
    expect(other.updateProfile).toHaveBeenCalledWith("developer", {
      harness: "",
      model: "",
      thinking: "low",
    });
    act(() => root.unmount());

    root = createRoot(container);
    const modelOverride = developer({ model: "gpt-profile" });
    const custom = fakeApi(modelOverride);
    renderEditor(modelOverride, custom.api, vi.fn(), {
      effectiveHarness: "custom-codex-command",
      effectiveModel: "gpt-setup",
    });
    expect(select("developer harness").value).toBe("__default__");
    expect(input("developer custom model").value).toBe("gpt-profile");
    const customHarness = input("developer custom harness");
    expect(customHarness.value).toBe("");
    type(customHarness, "replacement-command");
    type(customHarness, "");
    expect(input("developer custom harness").value).toBe("");
    expect([...select("developer model").options].map((option) => option.value)).toContain(
      "__setup_default__",
    );
    type(select("developer model"), "__setup_default__");
    expect(select("developer model").value).toBe("__setup_default__");
    await clickAsync(saveButton()!);
    expect(custom.updateProfile).toHaveBeenCalledWith("developer", {
      harness: "",
      model: "",
      thinking: "low",
    });
  });

  it("reopens with the saved values, and the Agents page card shows them too", async () => {
    const { api, stored } = fakeApi(
      developer({ harness: "old-harness", model: "old-model", thinking: "low" }),
    );
    const onClose = vi.fn();

    renderEditor(stored(), api, onClose);
    type(input("developer custom harness"), "new-harness");
    type(input("developer custom model"), "new-model");
    type(select("developer thinking"), "max");
    await clickAsync(saveButton()!);
    act(() => root.unmount());

    // Reopening is a fresh mount with the row the board now holds.
    root = createRoot(container);
    renderEditor(stored(), api, onClose);
    expect(input("developer custom harness").value).toBe("new-harness");
    expect(input("developer custom model").value).toBe("new-model");
    expect(select("developer thinking").value).toBe("max");
    act(() => root.unmount());

    root = createRoot(container);
    act(() => {
      root.render(createElement(AgentsPage, { api }));
    });
    await act(async () => undefined);
    expect(card()).not.toBeNull();
    expect(input("developer custom harness").value).toBe("new-harness");
    expect(input("developer custom model").value).toBe("new-model");
    expect(select("developer thinking").value).toBe("max");
  });

  it("keeps the editor open with the server's message when a save is refused", async () => {
    const profile = developer({ harness: "old-harness", model: "old-model", thinking: "low" });
    const { api } = fakeApi(profile);
    const onClose = vi.fn();
    const refusal = "thinking must be one of off, minimal, low, medium, high, xhigh, max";

    act(() => {
      root.render(
        createElement(AgentEditor, {
          api,
          profile,
          onSave: async () => {
            throw new Error(refusal);
          },
          onClose,
        }),
      );
    });

    type(select("developer thinking"), "max");
    await clickAsync(saveButton()!);

    expect(editor()).not.toBeNull();
    expect(errorLine()?.textContent).toBe(refusal);
    expect(onClose).not.toHaveBeenCalled();

    // A refused save never reached the stored row, so the card still has the old values.
    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(createElement(AgentsPage, { api }));
    });
    await act(async () => undefined);
    expect(input("developer custom harness").value).toBe("old-harness");
    expect(input("developer custom model").value).toBe("old-model");
    expect(select("developer thinking").value).toBe("low");
  });
});
