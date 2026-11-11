// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Plan } from "../src/orchestrator/types.js";
import { NewTaskDialog, type TaskTurn } from "../src/web/components/new-task.js";
import { BoardModeProvider, type BoardModeValue } from "../src/web/lib/board-mode.js";

const online: BoardModeValue = {
  offline: false,
  lastSeen: null,
  lastUpdated: null,
  versionMismatch: false,
  canWrite: true,
  remote: false,
};

const offline: BoardModeValue = { ...online, offline: true, canWrite: false };

const empty: Plan = { reply: "Not enough to go on.", questions: [], cards: [] };

const dictation = {
  status: async () => ({
    ready: true,
    bin: "whisper-cli",
    server: "whisper-server",
    model: "ggml-base.en.bin",
    canPrepare: false,
    reason: null,
  }),
  prepare: async () => ({
    ready: true,
    bin: "whisper-cli",
    server: "whisper-server",
    model: "ggml-base.en.bin",
    canPrepare: false,
    reason: null,
  }),
  transcribe: async () => "",
};

/** A turn the test decides when to settle, so "in flight" is observable. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Props extends Partial<Parameters<typeof NewTaskDialog>[0]> {
  mode?: BoardModeValue;
}

function render(props: Props = {}): ReactElement {
  const { mode = online, ...over } = props;
  return createElement(BoardModeProvider, {
    value: mode,
    children: createElement(NewTaskDialog, {
      busy: false,
      status: null,
      indexing: false,
      onStart: async () => ({ id: "s1", plan: empty }),
      onAnswer: async () => ({ id: "s1", plan: empty }),
      onConfirm: async () => undefined,
      onQuick: async () => undefined,
      onDiscard: async () => undefined,
      onUpload: async () => ".zelio/attachments/x.png",
      onClose: () => undefined,
      dictation,
      ...over,
    }),
  });
}

/** The three doors out of the dialog, all of them inside `act`. */
const escape = () => {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
};

const clickBackdrop = (backdrop: Element) => {
  act(() => {
    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

const clickX = (button: Element) => {
  act(() => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

const panel = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="New task"]');
const backdrop = () => document.querySelector<HTMLElement>('[role="dialog"]')?.parentElement;
const xButton = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label="Close new task"]');
const description = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Describe the task"]');
const shots = () => document.querySelector<HTMLElement>('[aria-label="Attached screenshots"]');
const refusal = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"] p')].find((line) =>
    /still drafting/i.test(line.textContent ?? ""),
  );

const type = (value: string) => {
  const field = description();
  if (!field) throw new Error("no description field");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const attach = (name = "shot.png") => {
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!picker) throw new Error("no file picker");
  const file = new File(["png"], name, { type: "image/png" });
  Object.defineProperty(picker, "files", { value: [file], configurable: true });
  act(() => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

describe("closing the new-task dialog while a planner turn is in flight", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    // Blob URLs are the strip's identity; the dialog only needs them to differ.
    let created = 0;
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: () => `blob:shot-${++created}`,
      revokeObjectURL: () => undefined,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const mount = (props: Props = {}) => {
    act(() => {
      root.render(render(props));
    });
  };

  it("refuses Escape, the backdrop and the X while busy, and keeps the draft", () => {
    const onClose = vi.fn();
    mount({ busy: true, onClose });
    type("weekly digests on Monday");
    attach();

    expect(description()?.value).toBe("weekly digests on Monday");
    expect(shots()).not.toBeNull();

    escape();
    expect(panel()).not.toBeNull();
    expect(refusal()?.textContent).toBeTruthy();

    clickBackdrop(backdrop()!);
    expect(panel()).not.toBeNull();

    clickX(xButton()!);
    expect(panel()).not.toBeNull();

    // The text and the screenshot are still the person's, not a discarded turn.
    expect(description()?.value).toBe("weekly digests on Monday");
    expect(shots()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("refuses a second Escape: there is no force-close", () => {
    const onClose = vi.fn();
    mount({ busy: true, onClose });

    escape();
    escape();

    expect(panel()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on all three doors when nothing is running", () => {
    const onClose = vi.fn();
    mount({ onClose, onDiscard: async () => undefined });

    escape();
    clickBackdrop(backdrop()!);
    clickX(xButton()!);

    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("still closes on Escape offline, because offline is not a turn", () => {
    const onClose = vi.fn();
    mount({ mode: offline, onClose });

    escape();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lifts the lock when the turn lands", async () => {
    const onClose = vi.fn();
    const turn = deferred<TaskTurn>();
    mount({ onClose, onStart: () => turn.promise });
    type("weekly digests");

    const field = description()!;
    act(() => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    // The turn is in flight: Escape is refused.
    escape();
    expect(panel()).not.toBeNull();
    expect(refusal()).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      turn.resolve({ id: "s1", plan: empty });
    });

    // The landing is visible: the refusal is gone and the turn's stage is on.
    expect(panel()?.getAttribute("data-stage")).toBe("empty");
    expect(refusal()).toBeUndefined();

    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lifts the lock when the turn fails", async () => {
    const onClose = vi.fn();
    const turn = deferred<TaskTurn>();
    mount({ onClose, onStart: () => turn.promise });
    type("weekly digests");

    const field = description()!;
    act(() => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    escape();
    expect(panel()).not.toBeNull();
    expect(refusal()).toBeTruthy();

    await act(async () => {
      turn.reject(new Error("the planner could not start"));
    });

    expect(refusal()).toBeUndefined();

    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
