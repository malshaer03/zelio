// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DraftCard, Plan } from "../src/orchestrator/types.js";
import { NewTaskDialog, type TaskTurn } from "../src/web/components/new-task.js";
import { BoardModeProvider, type BoardModeValue } from "../src/web/lib/board-mode.js";
import { keepTaskCards, type KeptTask } from "../src/web/lib/keep-task.js";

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

const card = (over: Partial<DraftCard> = {}): DraftCard => ({
  id: "c1",
  title: "Weekly digests",
  goal: "Digests arrive once a week.",
  out_of_scope: "Daily digests.",
  acceptance: "A digest exists for the week that was.",
  likely_files: ["src/digest.ts"],
  rationale: "You said digests should be weekly.",
  assumed: [],
  decided: [],
  ...over,
});

const review: Plan = {
  reply: "Drafted it.",
  questions: [],
  cards: [card(), card({ id: "c2", title: "Daily rollups" })],
};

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

const send = () => {
  const field = description();
  if (!field) throw new Error("no description field");
  act(() => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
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

/** What the dialog handed back on the door it was closed through. */
const kept = (onClose: ReturnType<typeof vi.fn>, call = 0): KeptTask | undefined =>
  onClose.mock.calls[call]?.[0] as KeptTask | undefined;

describe("closing the new-task dialog", () => {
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

  const reachReview = async (props: Props = {}) => {
    mount({ onStart: async () => ({ id: "s1", plan: review }), ...props });
    type("weekly digests on Monday");
    send();
    await act(async () => {
      await Promise.resolve();
    });
    expect(panel()?.getAttribute("data-stage")).toBe("review");
  };

  it("keeps one draft per card when Escape closes the review", async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn(async () => undefined);
    await reachReview({ onClose, onConfirm });

    escape();

    expect(onClose).toHaveBeenCalledTimes(1);
    const keep = kept(onClose);
    expect(await keep?.cards).toEqual(review.cards);
    // Keeping is not confirming: nothing was sent and no run starts.
    expect(onConfirm).not.toHaveBeenCalled();
    expect(refusal()).toBeUndefined();
  });

  it("keeps the same cards through the backdrop and the X", async () => {
    const onClose = vi.fn();
    await reachReview({ onClose });

    clickBackdrop(backdrop()!);
    expect(await kept(onClose, 0)?.cards).toEqual(review.cards);

    // `onClose` is a spy here, so the dialog is still mounted for the second door.
    clickX(xButton()!);
    expect(await kept(onClose, 1)?.cards).toEqual(review.cards);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("closes at once while a turn is in flight, with no refusal line", async () => {
    const onClose = vi.fn();
    const turn = deferred<TaskTurn>();
    mount({ onClose, onStart: () => turn.promise });
    type("weekly digests");
    send();

    escape();

    // The close is immediate: the dialog is not held hostage by the turn.
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(refusal()).toBeUndefined();

    // The turn still lands, and the cards it reached are what gets kept.
    await act(async () => {
      turn.resolve({ id: "s1", plan: review });
    });
    expect(await kept(onClose)?.cards).toEqual(review.cards);
  });

  it("keeps nothing when a closed turn fails on its own", async () => {
    const onClose = vi.fn();
    const turn = deferred<TaskTurn>();
    mount({ onClose, onStart: () => turn.promise });
    type("weekly digests");
    send();

    escape();
    // Attach the failure expectation here: the keep promise is this test's to
    // watch, and an unhandled tick between close and landing is not a bug.
    const landed = expect(kept(onClose)?.cards).rejects.toThrow("the planner could not start");
    await act(async () => {
      turn.reject(new Error("the planner could not start"));
    });

    await landed;
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps nothing when no card was reached", () => {
    const onClose = vi.fn();
    mount({ onClose });
    type("weekly digests on Monday");
    attach();

    escape();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(kept(onClose)).toBeUndefined();
    expect(refusal()).toBeUndefined();
  });

  it("keeps nothing on the 'not enough to go on' step", async () => {
    const onClose = vi.fn();
    mount({ onClose });
    type("weekly digests");
    send();
    await act(async () => {
      await Promise.resolve();
    });
    expect(panel()?.getAttribute("data-stage")).toBe("empty");

    escape();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(kept(onClose)).toBeUndefined();
  });

  it("closes on all three doors when nothing is running", () => {
    const onClose = vi.fn();
    mount({ onClose, onDiscard: async () => undefined });

    escape();
    clickBackdrop(backdrop()!);
    clickX(xButton()!);

    expect(onClose).toHaveBeenCalledTimes(3);
    expect(onClose.mock.calls.every(([keep]) => keep === undefined)).toBe(true);
  });

  it("still closes on Escape offline, because offline is not a turn", () => {
    const onClose = vi.fn();
    mount({ mode: offline, onClose });

    escape();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not keep the cards the person just confirmed or discarded", async () => {
    const onClose = vi.fn();
    const confirm = deferred<void>();
    await reachReview({ onClose, onConfirm: () => confirm.promise });

    const confirmButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => /confirm/i.test(button.textContent ?? ""),
    );
    expect(confirmButton).toBeTruthy();
    act(() => {
      confirmButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    // The confirm is writing the cards; closing must not write them twice.
    escape();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(kept(onClose)).toBeUndefined();

    await act(async () => {
      confirm.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("keeping a closed wizard's cards as drafts", () => {
  it("creates one unconfirmed ticket per card, in order", async () => {
    const created: string[] = [];
    const failure = await keepTaskCards(
      { cards: [card(), card({ id: "c2" })], attachments: ["shot.png"] },
      async (item) => {
        created.push(item.title);
      },
    );

    expect(failure).toBeNull();
    expect(created).toEqual(["Weekly digests", "Weekly digests"]);
  });

  it("tells the session the cards were kept, not started", async () => {
    const confirm = vi.fn(async () => undefined);
    const failure = await keepTaskCards(
      { cards: [card(), card({ id: "c2" })], attachments: [], session: "session-1" },
      async () => undefined,
      confirm,
    );

    expect(failure).toBeNull();
    expect(confirm).toHaveBeenCalledWith({ created: 0, kept: 2 }, "session-1");
  });

  it("waits for a session id that is still landing with the first turn", async () => {
    const session = deferred<string | null>();
    const confirm = vi.fn(async () => undefined);
    const keeping = keepTaskCards(
      { cards: [card()], attachments: [], session: session.promise },
      async () => undefined,
      confirm,
    );

    expect(confirm).not.toHaveBeenCalled();
    session.resolve("session-2");
    expect(await keeping).toBeNull();
    expect(confirm).toHaveBeenCalledWith({ created: 0, kept: 1 }, "session-2");
  });

  it("keeps the tickets even when the transcript line cannot be written", async () => {
    const created: string[] = [];
    const failure = await keepTaskCards(
      { cards: [card()], attachments: [], session: "session-3" },
      async (item) => {
        created.push(item.title);
      },
      async () => {
        throw new Error("could not close the plan (500)");
      },
    );

    // The ticket exists; the conversation row is the only casualty.
    expect(failure).toBeNull();
    expect(created).toEqual(["Weekly digests"]);
  });

  it("waits for a turn that was still in flight", async () => {
    const turn = deferred<DraftCard[]>();
    const created: string[] = [];
    const keeping = keepTaskCards({ cards: turn.promise, attachments: [] }, async (item) => {
      created.push(item.title);
    });

    expect(created).toEqual([]);
    turn.resolve([card()]);
    expect(await keeping).toBeNull();
    expect(created).toEqual(["Weekly digests"]);
  });

  it("keeps the tickets already created and reports the server's message", async () => {
    const created: string[] = [];
    const confirm = vi.fn(async () => undefined);
    const failure = await keepTaskCards(
      { cards: [card(), card({ id: "c2" })], attachments: [], session: "session-4" },
      async (item) => {
        if (item.id === "c2") throw new Error("could not create ticket (500)");
        created.push(item.title);
      },
      confirm,
    );

    expect(created).toEqual(["Weekly digests"]);
    expect(failure).toBe("could not create ticket (500)");
    // A partial keep is still a keep, and the receipt names the real count.
    expect(confirm).toHaveBeenCalledWith({ created: 0, kept: 1 }, "session-4");
  });

  it("says nothing when there was nothing to keep", async () => {
    const create = vi.fn(async () => undefined);

    expect(await keepTaskCards(undefined, create)).toBeNull();
    expect(await keepTaskCards({ cards: [], attachments: [] }, create)).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });
});
