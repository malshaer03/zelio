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

type Props = Partial<Parameters<typeof NewTaskDialog>[0]>;

function render(props: Props = {}): ReactElement {
  return createElement(BoardModeProvider, {
    value: online,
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
      ...props,
    }),
  });
}

const panel = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="New task"]');
const description = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Describe the task"]');
const refusal = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"] p')].find((line) =>
    /still drafting/i.test(line.textContent ?? ""),
  );
const stopButton = () =>
  panel()?.querySelector<HTMLButtonElement>('button[aria-label="Stop the planner"]');
const named = (text: string) =>
  [...(panel()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent === text,
  );
const attach = () => {
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(["png"], "shot.png", { type: "image/png" });
  Object.defineProperty(picker, "files", { value: [file], configurable: true });
  act(() => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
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

const type = (value: string) => {
  const field = description();
  if (!field) throw new Error("no description field");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const submit = async () => {
  await act(async () => {
    description()!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
};

describe("stopping a planner turn from the new-task dialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: () => "blob:shot",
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

  it("shows Stop beside the progress lines, not in the footer, and only while a turn runs", async () => {
    const turn = deferred<TaskTurn>();
    mount({ onStart: () => turn.promise });
    expect(stopButton()).toBeFalsy();
    type("weekly digests");
    await submit();

    expect(stopButton()).toBeTruthy();
    expect(stopButton()!.closest("footer")).toBeNull();
    expect(stopButton()!.parentElement?.textContent).toContain("Stop");

    await act(async () => turn.resolve({ id: "s1", plan: empty }));
    expect(stopButton()).toBeFalsy();
  });

  it("Stop ends the wait, keeps the description, and takes a new submission", async () => {
    const first = deferred<TaskTurn>();
    const onStart = vi.fn(() =>
      onStart.mock.calls.length === 1 ? first.promise : Promise.resolve({ id: "s2", plan: empty }),
    );
    mount({ onStart });
    type("weekly digests");
    await submit();

    const row = stopButton()!.parentElement;
    act(() => stopButton()!.click());

    expect(stopButton()).toBeFalsy();
    expect(named("Discard")?.parentElement).toBe(row);
    expect(description()?.value).toBe("weekly digests");
    expect(refusal()).toBeUndefined();

    await submit();
    expect(onStart).toHaveBeenCalledTimes(2);
    expect(named("Discard")).toBeUndefined();
    expect(panel()?.getAttribute("data-stage")).toBe("empty");
  });

  it("drops a result that lands after Stop: no questions, no cards, and the turn is discarded", async () => {
    const late = deferred<TaskTurn>();
    const onQuestion = vi.fn();
    const onConfirm = vi.fn(async () => undefined);
    const onDiscard = vi.fn(async () => undefined);
    mount({ onStart: () => late.promise, onQuestion, onConfirm, onDiscard });
    type("weekly digests");
    await submit();

    act(() => stopButton()!.click());
    await act(async () =>
      late.resolve({
        id: "late",
        plan: {
          reply: "Choose",
          cards: [
            {
              id: "c1",
              title: "Ghost card",
              goal: "Should never appear",
              out_of_scope: "",
              acceptance: "",
              likely_files: [],
              rationale: "",
              assumed: [],
              decided: [],
            },
          ],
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
    expect(onDiscard).toHaveBeenCalledWith("late", [
      expect.objectContaining({ title: "Ghost card" }),
    ]);
    expect(panel()?.getAttribute("data-stage")).toBe("describe");
    expect(panel()?.textContent).not.toContain("Ghost card");
    expect(description()?.value).toBe("weekly digests");
  });

  it("Discard after Stop drops the planning session and its uploads, then closes", async () => {
    const reply = deferred<TaskTurn>();
    const onAnswer = vi.fn(() => reply.promise);
    const onDiscard = vi.fn(async () => undefined);
    const onForget = vi.fn(async () => undefined);
    const onClose = vi.fn();
    mount({
      onStart: async () => ({ id: "s1", plan: asked }),
      onAnswer,
      onDiscard,
      onForget,
      onClose,
      onUpload: async () => ".zelio/attachments/x.png",
    });
    attach();
    type("weekly digests");
    await submit();
    expect(panel()?.getAttribute("data-stage")).toBe("questions");

    act(() => named("Not sure")!.click());
    expect(onAnswer).toHaveBeenCalledOnce();
    act(() => stopButton()!.click());
    act(() => named("Discard")!.click());

    expect(onDiscard).toHaveBeenCalledWith("s1", []);
    expect(onForget).toHaveBeenCalledWith([".zelio/attachments/x.png"]);
    expect(onClose).toHaveBeenCalledOnce();

    act(() => root.render(null));
    mount();
    expect(description()?.value).toBe("");
    expect(stopButton()).toBeFalsy();
    expect(named("Discard")).toBeUndefined();
  });

  it("Discard after Stop on a first turn drops its uploads and the result that lands later", async () => {
    const late = deferred<TaskTurn>();
    const onQuestion = vi.fn();
    const onDiscard = vi.fn(async () => undefined);
    const onForget = vi.fn(async () => undefined);
    const onClose = vi.fn();
    mount({
      onStart: () => late.promise,
      onQuestion,
      onDiscard,
      onForget,
      onClose,
      onUpload: async () => ".zelio/attachments/x.png",
    });
    attach();
    type("weekly digests");
    await submit();

    act(() => stopButton()!.click());
    act(() => named("Discard")!.click());

    expect(onClose).toHaveBeenCalledOnce();
    expect(onForget).toHaveBeenCalledWith([".zelio/attachments/x.png"]);
    expect(onDiscard).not.toHaveBeenCalled();

    await act(async () => late.resolve({ id: "late", plan: asked }));
    expect(onQuestion).not.toHaveBeenCalled();
    expect(onDiscard).toHaveBeenCalledWith("late", []);
  });
});
