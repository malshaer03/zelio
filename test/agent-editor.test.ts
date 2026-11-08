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
  ) => {
    act(() => {
      root.render(
        createElement(AgentEditor, {
          api,
          profile,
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
    expect(input("developer harness").value).toBe("my-harness");
    expect(input("developer model").value).toBe("claude-sonnet-4");
    expect(select("developer thinking").value).toBe("high");

    type(input("developer harness"), "other-harness");
    type(input("developer model"), "claude-opus-4");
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

  it("reopens with the saved values, and the Agents page card shows them too", async () => {
    const { api, stored } = fakeApi(
      developer({ harness: "old-harness", model: "old-model", thinking: "low" }),
    );
    const onClose = vi.fn();

    renderEditor(stored(), api, onClose);
    type(input("developer harness"), "new-harness");
    type(input("developer model"), "new-model");
    type(select("developer thinking"), "max");
    await clickAsync(saveButton()!);
    act(() => root.unmount());

    // Reopening is a fresh mount with the row the board now holds.
    root = createRoot(container);
    renderEditor(stored(), api, onClose);
    expect(input("developer harness").value).toBe("new-harness");
    expect(input("developer model").value).toBe("new-model");
    expect(select("developer thinking").value).toBe("max");
    act(() => root.unmount());

    root = createRoot(container);
    act(() => {
      root.render(createElement(AgentsPage, { api }));
    });
    await act(async () => undefined);
    expect(card()).not.toBeNull();
    expect(input("developer harness").value).toBe("new-harness");
    expect(input("developer model").value).toBe("new-model");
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
    expect(input("developer harness").value).toBe("old-harness");
    expect(input("developer model").value).toBe("old-model");
    expect(select("developer thinking").value).toBe("low");
  });
});
