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
      onHide: () => undefined,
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
    /still drafting|finishing your tickets/i.test(line.textContent ?? ""),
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

describe("dismissing the new-task dialog", () => {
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

  /** Escape, the backdrop and the X, in that order. */
  const everyDoor = [escape, () => clickBackdrop(backdrop()!), () => clickX(xButton()!)];

  it("hides on Escape, the backdrop and the X while busy, without a refusal", () => {
    const onClose = vi.fn();
    const onHide = vi.fn();
    mount({ busy: true, onClose, onHide });
    type("weekly digests on Monday");
    attach();

    for (const [index, leave] of everyDoor.entries()) {
      leave();
      expect(onHide).toHaveBeenCalledTimes(index + 1);
      expect(refusal()).toBeUndefined();
    }

    // Closing only hides: nothing here offers to leave a running turn.
    expect(panel()?.textContent).not.toContain("Continue in Auto");
    expect(panel()?.textContent).not.toContain("Cancel planning");
    expect(description()?.value).toBe("weekly digests on Monday");
    expect(shots()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ["typed text", () => type("weekly digests")],
    ["a screenshot", () => attach()],
  ])("hides rather than closes a dialog holding %s", (_, fill) => {
    const onClose = vi.fn();
    const onHide = vi.fn();
    mount({ onClose, onHide });
    fill();

    for (const leave of everyDoor) leave();

    expect(onHide).toHaveBeenCalledTimes(3);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("ignores the keyboard while hidden", () => {
    const onClose = vi.fn();
    const onHide = vi.fn();
    mount({ hidden: true, onClose, onHide });
    const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });

    act(() => {
      document.dispatchEvent(key);
    });

    // Not prevented either: Escape belongs to whatever is on screen.
    expect(key.defaultPrevented).toBe(false);
    expect(onHide).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on all three doors when the dialog is empty", () => {
    const onClose = vi.fn();
    const onHide = vi.fn();
    mount({ onClose, onHide });
    type("   ");

    for (const leave of everyDoor) leave();

    expect(onClose).toHaveBeenCalledTimes(3);
    expect(onHide).not.toHaveBeenCalled();
  });

  it("still closes an empty dialog on Escape offline, because offline is not a turn", () => {
    const onClose = vi.fn();
    mount({ mode: offline, onClose });

    escape();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each(["lands", "fails"])("keeps a turn started here when it %s after Escape", async (end) => {
    const onClose = vi.fn();
    const onHide = vi.fn();
    const onDiscard = vi.fn(async () => undefined);
    const turn = deferred<TaskTurn>();
    mount({ onClose, onHide, onDiscard, onStart: () => turn.promise });
    type("weekly digests");

    const field = description()!;
    act(() => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    escape();
    expect(onHide).toHaveBeenCalledTimes(1);
    mount({ hidden: true, onClose, onHide, onDiscard, onStart: () => turn.promise });

    await act(async () => {
      if (end === "lands") turn.resolve({ id: "s1", plan: empty });
      else turn.reject(new Error("the planner could not start"));
    });

    // The result is drawn behind the curtain, not dropped.
    if (end === "lands") expect(panel()?.getAttribute("data-stage")).toBe("empty");
    else expect(panel()?.textContent).toContain("the planner could not start");
    expect(panel()?.textContent).not.toContain("Discard");
    expect(onDiscard).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("hides on every door mid-turn, offers no leave buttons, and reopens with Stop", async () => {
    const turn = deferred<TaskTurn>();
    const onHide = vi.fn();
    const onClose = vi.fn();
    mount({ onStart: () => turn.promise, onHide, onClose });
    type("weekly digests");
    await act(async () => {
      description()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(panel()?.textContent).not.toContain("Continue in Auto");
    expect(panel()?.textContent).not.toContain("Cancel planning");

    for (const [index, leave] of everyDoor.entries()) {
      leave();
      expect(onHide).toHaveBeenCalledTimes(index + 1);
      expect(panel()?.textContent).not.toContain("Continue in Auto");
      expect(panel()?.textContent).not.toContain("Cancel planning");
    }
    expect(onClose).not.toHaveBeenCalled();

    mount({ onStart: () => turn.promise, onHide, onClose, hidden: true });
    mount({ onStart: () => turn.promise, onHide, onClose, hidden: false });
    expect(panel()?.querySelector('button[aria-label="Stop the planner"]')).not.toBeNull();
    expect(description()?.value).toBe("weekly digests");
    expect(onClose).not.toHaveBeenCalled();
  });

  const footer = () => panel()!.querySelector("footer")!;
  const footerButtons = () =>
    [...footer().querySelectorAll("button")].map(
      (button) => button.getAttribute("aria-label") ?? button.textContent,
    );
  const named = (text: string) =>
    [...panel()!.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === text,
    );
  const control = (selector: string) => footer().querySelector<HTMLButtonElement>(selector);
  const stopButton = () =>
    panel()!.querySelector<HTMLButtonElement>('button[aria-label="Stop the planner"]');
  const idleControls = ["Attach a screenshot", "Dictate the description", "Plan", "Skip planning"];

  it("leaves only the lightning in the footer while a planner turn runs, and the controls return after Stop", async () => {
    const turn = deferred<TaskTurn>();
    mount({ onStart: () => turn.promise });
    type("weekly digests");
    expect(footerButtons()).toEqual(expect.arrayContaining(idleControls));

    await act(async () => {
      named("Plan")!.click();
    });
    expect(footerButtons()).toEqual(["Finish in auto"]);
    expect(control('button[aria-label="Finish in auto"]')?.disabled).toBe(false);

    act(() => stopButton()!.click());
    expect(named("Discard")).toBeTruthy();
    expect(footer().contains(named("Discard")!)).toBe(false);
    expect(footerButtons()).toEqual(expect.arrayContaining(idleControls));
    for (const selector of [
      'button[aria-label^="Planner:"]',
      'button[aria-label^="Planner effort:"]',
      'button[aria-label="Attach a screenshot"]',
      'button[aria-label="Dictate the description"]',
      'button[title="Plan (Enter)"]',
    ]) {
      expect(control(selector)?.disabled).toBe(false);
    }
  });

  it("while an answer turn runs, the footer is the lightning alone, and Stop brings the questions controls back", async () => {
    const answer = deferred<TaskTurn>();
    const plan: Plan = {
      reply: "Choose",
      cards: [],
      questions: [
        {
          id: "q1",
          text: "Which?",
          derived: false,
          options: [{ id: "a", label: "A", cost: "", recommended: false }],
        },
        {
          id: "q2",
          text: "How big?",
          derived: false,
          options: [{ id: "b", label: "B", cost: "", recommended: false }],
        },
      ],
    };
    mount({ onStart: async () => ({ id: "s1", plan }), onAnswer: () => answer.promise });
    type("original description");
    await act(async () => {
      description()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(panel()?.getAttribute("data-stage")).toBe("questions");
    const questionControls = ["Back", "Not sure", "Next"];
    expect(footerButtons()).toEqual(expect.arrayContaining(questionControls));

    act(() => named("Not sure")!.click());
    expect(footerButtons()).toEqual(["Finish in auto"]);

    act(() => stopButton()!.click());
    expect(named("Discard")).toBeTruthy();
    expect(footerButtons()).toEqual(expect.arrayContaining(questionControls));
  });

  it("keeps the offline note in the footer, with the idle controls beside it", () => {
    mount({ mode: offline });
    expect(footer().textContent).toContain("Mac offline. The draft is kept; starting is disabled.");
    expect(footerButtons()).toEqual(expect.arrayContaining(idleControls));
  });

  it("Finish in auto is offered while an answer turn runs and files the description", async () => {
    const answer = deferred<TaskTurn>();
    const onQuick = vi.fn();
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const onDiscard = vi.fn(async () => undefined);
    const asked: Plan = {
      reply: "Choose",
      cards: [],
      questions: [
        {
          id: "q",
          text: "Which?",
          derived: false,
          options: [{ id: "a", label: "A", cost: "", recommended: false }],
        },
      ],
    };
    mount({
      onStart: async () => ({ id: "s1", plan: asked }),
      onAnswer: () => answer.promise,
      onQuick,
      onConfirm,
      onClose,
      onDiscard,
    });
    type("original description");
    await act(async () => {
      description()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(panel()?.getAttribute("data-stage")).toBe("questions");

    act(() =>
      [...panel()!.querySelectorAll("button")]
        .find((button) => button.textContent === "Not sure")!
        .click(),
    );
    const finish = panel()!.querySelector<HTMLButtonElement>('button[aria-label="Finish in auto"]');
    expect(finish).not.toBeNull();
    expect(finish!.disabled).toBe(false);
    expect(finish!.title).toBe("Finish in auto");
    act(() => finish!.click());

    expect(onQuick).toHaveBeenCalledWith(
      expect.objectContaining({ goal: "original description" }),
      [],
      "pi",
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(onDiscard).toHaveBeenCalledWith("s1", []);
    await act(async () =>
      answer.resolve({ id: "s1", plan: { reply: "Done", cards: [], questions: [] } }),
    );
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onQuick).toHaveBeenCalledOnce();
  });

  it("Finish in auto suppresses a pending result and its question alert", async () => {
    const turn = deferred<TaskTurn>();
    const onQuick = vi.fn();
    const onQuestion = vi.fn();
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const onDiscard = vi.fn(async () => undefined);
    const onForget = vi.fn(async () => undefined);
    mount({
      onStart: () => turn.promise,
      onQuick,
      onQuestion,
      onConfirm,
      onClose,
      onDiscard,
      onForget,
    });
    type("original description");
    attach();
    await act(async () => {
      description()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    const finish = panel()!.querySelector<HTMLButtonElement>(
      'button[aria-label="Finish in auto"]',
    )!;
    expect(finish.disabled).toBe(false);
    expect(finish.title).toBe("Finish in auto");
    act(() => finish.click());
    expect(onQuick).toHaveBeenCalledWith(
      expect.objectContaining({ goal: "original description" }),
      [expect.objectContaining({ name: "shot.png" })],
      "pi",
    );
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () =>
      turn.resolve({
        id: "late",
        plan: {
          reply: "Choose",
          cards: [],
          questions: [
            {
              id: "q",
              text: "Which?",
              derived: false,
              options: [{ id: "a", label: "A", cost: "", recommended: false }],
            },
          ],
        },
      }),
    );
    expect(onQuestion).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onDiscard).toHaveBeenCalledWith("late", []);
    expect(onForget).toHaveBeenCalledWith([".zelio/attachments/x.png"]);
  });

  it("hides a confirmation in progress without offering Auto or cancellation", async () => {
    const confirmation = deferred<void>();
    const onConfirm = vi.fn(() => confirmation.promise);
    const onQuick = vi.fn();
    const onClose = vi.fn();
    const onHide = vi.fn();
    const card = {
      id: "c1",
      title: "Widget",
      goal: "Ship widget",
      out_of_scope: "Other work",
      acceptance: "Widget works",
      likely_files: ["src/widget.ts"],
      rationale: "Requested",
      assumed: [],
      decided: [],
    };
    mount({
      onStart: async () => ({ id: "s1", plan: { reply: "Ready", cards: [card], questions: [] } }),
      onConfirm,
      onQuick,
      onClose,
      onHide,
    });
    type("Ship widget");
    await act(async () =>
      description()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    );
    act(() =>
      [...panel()!.querySelectorAll("button")]
        .find((button) => button.textContent === "Confirm")!
        .click(),
    );
    for (const [index, leave] of everyDoor.entries()) {
      leave();
      expect(onHide).toHaveBeenCalledTimes(index + 1);
      expect(refusal()).toBeUndefined();
      expect(panel()?.textContent).not.toContain("Continue in Auto");
      expect(panel()?.textContent).not.toContain("Cancel planning");
      expect(onClose).not.toHaveBeenCalled();
    }
    expect(onQuick).not.toHaveBeenCalled();
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(panel()?.querySelector('button[aria-label="Stop the planner"]')).toBeFalsy();
    await act(async () => confirmation.resolve());
    expect(onClose).toHaveBeenCalledOnce();
  });
});
