// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NewTaskDialog } from "../src/web/components/new-task.js";
import { TicketCard } from "../src/web/components/ticket-card.js";
import type { Ticket } from "../src/web/lib/api.js";
import { BoardModeProvider, type BoardModeValue } from "../src/web/lib/board-mode.js";

const online: BoardModeValue = {
  offline: false,
  lastSeen: null,
  lastUpdated: null,
  versionMismatch: false,
  canWrite: true,
  remote: false,
};
const dictation = {
  status: async () => ({
    ready: true,
    bin: "",
    server: "",
    model: "",
    canPrepare: false,
    reason: null,
  }),
  prepare: async () => ({
    ready: true,
    bin: "",
    server: "",
    model: "",
    canPrepare: false,
    reason: null,
  }),
  transcribe: async () => "",
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const mount = (child: React.ReactNode) =>
  act(() => root.render(createElement(BoardModeProvider, { value: online, children: child })));
const type = (text: string) => {
  const field = container.querySelector("textarea")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const dialog = (over: Partial<Parameters<typeof NewTaskDialog>[0]>) =>
  createElement(NewTaskDialog, {
    busy: false,
    status: null,
    indexing: false,
    onStart: async () => new Promise<never>(() => undefined),
    onAnswer: async () => new Promise<never>(() => undefined),
    onConfirm: async () => undefined,
    onQuick: () => undefined,
    onDiscard: async () => undefined,
    onUpload: async () => "",
    onClose: () => undefined,
    dictation,
    ...over,
  });
const primary = () => container.querySelector<HTMLButtonElement>("[data-start-split] button")!;
const toggle = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Choose how to start"]')!;
const skipItem = () =>
  container.querySelector<HTMLButtonElement>('[role="menuitemradio"][data-choice="skip"]');
/** Picks Skip planning from the split menu, the way a person does. */
const chooseSkip = () => {
  act(() => toggle().click());
  act(() => skipItem()!.click());
};

describe("Auto task mode", () => {
  it("is disabled without a description and closes before the board has answered", () => {
    const onConfirm = vi.fn(async () => undefined);
    const onStart = vi.fn(async () => new Promise<never>(() => undefined));
    const onAnswer = vi.fn(async () => new Promise<never>(() => undefined));
    // The board never answers: a close that waited on it would never happen.
    const onQuick = vi.fn(() => new Promise<never>(() => undefined) as unknown as void);
    const onClose = vi.fn();
    mount(dialog({ onStart, onAnswer, onConfirm, onQuick, onClose }));
    expect(primary().textContent).toBe("Plan");
    expect(primary().disabled).toBe(true);
    expect(toggle().disabled).toBe(true);
    type("Ship the widget");
    expect(primary().disabled).toBe(false);
    chooseSkip();
    expect(primary().textContent).toBe("Skip planning");
    expect(container.querySelector('[role="menu"]')).toBeNull();
    // No await: the close is part of the click, not of anything it started.
    act(() => primary().click());
    expect(onQuick).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Ship the widget",
        goal: "Ship the widget",
        out_of_scope: "",
        acceptance: "",
      }),
      [],
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(onStart).not.toHaveBeenCalled();
    expect(onAnswer).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("plans from the Plan button, and closes the split menu on an outside press", async () => {
    const onStart = vi.fn(async (..._args: unknown[]) => new Promise<never>(() => undefined));
    const onQuick = vi.fn();
    mount(dialog({ onStart, onQuick }));
    type("Ship the widget");
    act(() => toggle().click());
    expect(container.querySelectorAll('[role="menuitemradio"]')).toHaveLength(2);
    act(() => document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
    expect(container.querySelector('[role="menu"]')).toBeNull();
    await act(async () => primary().click());
    // Planning waits for the screenshot upload step, which is empty here.
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledOnce());
    expect(onStart.mock.calls[0]?.[0]).toBe("Ship the widget");
    expect(onQuick).not.toHaveBeenCalled();
  });

  it("closes without uploading an attached screenshot first", () => {
    const onUpload = vi.fn(async () => new Promise<string>(() => undefined));
    const onQuick = vi.fn();
    const onClose = vi.fn();
    mount(dialog({ onUpload, onQuick, onClose }));
    const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["png"], "shot.png", { type: "image/png" });
    Object.defineProperty(picker, "files", { value: [file], configurable: true });
    act(() => {
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    type("First line\nsecond line");
    chooseSkip();
    act(() => primary().click());
    expect(onUpload).not.toHaveBeenCalled();
    expect(onQuick).toHaveBeenCalledWith(expect.objectContaining({ title: "First line" }), [file]);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows the prepare status sticker on Todo quick tickets", () => {
    // A happy-dom file cannot import the db: `node:sqlite` does not bundle for
    // the client environment on Node 22, which is what CI runs.
    const ticket: Ticket = {
      id: "t-quick",
      title: "Draft",
      goal: "",
      out_of_scope: "",
      acceptance: "",
      likely_files: [],
      attachments: [],
      state: "todo",
      profile: null,
      blocker_kind: null,
      blocker_reason: null,
      blocker_unblock: null,
      quick: true,
      prepare_error: null,
      created_at: "2026-11-11T00:00:00.000Z",
      updated_at: "2026-11-11T00:00:00.000Z",
      confirmed_at: null,
    };
    mount(createElement(TicketCard, { ticket, onOpen: () => undefined }));
    expect(container.textContent).toContain("Drafting");
    act(() =>
      root.render(
        createElement(BoardModeProvider, {
          value: online,
          children: createElement(TicketCard, {
            ticket: { ...ticket, prepare_error: "planner failed" },
            onOpen: () => undefined,
          }),
        }),
      ),
    );
    expect(container.textContent).toContain("Needs you");
  });
});
