// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DraftCard, Plan } from "../src/orchestrator/types.js";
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

const card = (over: Partial<DraftCard> = {}): DraftCard => ({
  id: "c1",
  title: "Split the UI from the API",
  goal: "The UI and the API ship separately.",
  out_of_scope: "Auth.",
  acceptance: "The UI renders with the API mocked.",
  likely_files: ["src/web/App.tsx"],
  rationale: "You asked for the split.",
  assumed: [],
  decided: [],
  ...over,
});

const first: Plan = { reply: "First draft.", questions: [], cards: [card()] };
const revised: Plan = {
  reply: "Split it: one card for the API, one for the UI.",
  questions: [],
  cards: [card({ title: "Serve the API alone" }), card({ id: "c2", title: "Render the UI" })],
};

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
      onStart: async () => ({ id: "s1", plan: first }),
      onAnswer: async () => ({ id: "s1", plan: revised }),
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

const description = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Describe the task"]');
const commentIcon = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label="Add a comment to the draft"]');
const commentField = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment on the draft"]');
const commentForm = () =>
  document.querySelector<HTMLFormElement>('form[aria-label="Comment on the draft"]');
const reworkButton = () =>
  document.querySelector<HTMLButtonElement>(
    'form[aria-label="Comment on the draft"] button[type="submit"]',
  );
const heading = () => document.querySelector("h2")?.textContent;
const replyLine = (reply: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"] p')].find((line) =>
    line.textContent?.includes(reply),
  );

const type = (field: HTMLTextAreaElement | null, value: string) => {
  if (!field) throw new Error("no textarea to type into");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("a comment on the planner's draft", () => {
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

  /** Mounts the dialog and drafts the first card, so the draft is on the table. */
  async function draft(props: Props = {}) {
    act(() => {
      root.render(render(props));
    });
    type(description(), "split the UI from the API");
    await act(async () => {
      description()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  }

  it("shows the comment icon only once a draft exists", async () => {
    act(() => {
      root.render(render());
    });
    expect(commentIcon()).toBeNull();

    await draft();

    expect(heading()).toBe("Review the card");
    expect(commentIcon()).not.toBeNull();
  });

  it("sends one turn with the comment, saves the draft first, and replaces the draft", async () => {
    const order: string[] = [];
    const onSavePlan = vi.fn(async () => {
      order.push("save");
    });
    const onAnswer = vi.fn(async (..._args: unknown[]): Promise<TaskTurn> => {
      order.push("turn");
      return { id: "s1", plan: revised };
    });
    await draft({ onSavePlan, onAnswer });

    act(() => {
      commentIcon()!.click();
    });
    expect(commentField()).not.toBeNull();
    type(commentField(), "split the UI from the API");
    await act(async () => {
      commentForm()!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(order).toEqual(["save", "turn"]);
    expect(onSavePlan).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledTimes(1);
    const [session, text, answers] = onAnswer.mock.calls[0]!;
    expect(session).toBe("s1");
    expect(text).toContain("split the UI from the API");
    expect(answers).toEqual([]);

    expect(heading()).toBe("Review 2 cards");
    expect(replyLine(revised.reply)).toBeDefined();
    expect(replyLine(first.reply)).toBeUndefined();
    // The comment box is spent once the planner has answered.
    expect(commentForm()).toBeNull();
  });

  it("keeps the draft and the comment when the turn fails, and says why", async () => {
    await draft({
      onAnswer: async () => {
        throw new Error("the planner is down");
      },
    });

    act(() => {
      commentIcon()!.click();
    });
    type(commentField(), "split the UI from the API");
    await act(async () => {
      commentForm()!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(heading()).toBe("Review the card");
    expect(replyLine(first.reply)).toBeDefined();
    expect(commentField()?.value).toBe("split the UI from the API");
    expect(replyLine("the planner is down")).toBeDefined();
  });

  it("keeps a field the person edited when the comment does not change it", async () => {
    // The planner echoes the acceptance it wrote before the edit, and only renames the card.
    const onAnswer = vi.fn(async (..._args: unknown[]): Promise<TaskTurn> => ({
      id: "s1",
      plan: {
        reply: "Renamed it.",
        questions: [],
        cards: [card({ title: "Serve the API alone" })],
      },
    }));
    await draft({ onAnswer });

    const edited = "300px wide, checked in DevTools.";
    act(() => {
      document.querySelector<HTMLElement>('[data-spec-block="acceptance"]')!.click();
    });
    type(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="acceptance"]'), edited);
    act(() => {
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label="acceptance"]')!
        .dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    act(() => {
      commentIcon()!.click();
    });
    type(commentField(), "rename it to Serve the API alone");
    await act(async () => {
      commentForm()!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(heading()).toBe("Review the card");
    expect(document.querySelector('[data-spec-block="title"]')?.textContent).toContain(
      "Serve the API alone",
    );
    expect(document.querySelector('[data-spec-block="acceptance"]')?.textContent).toContain(edited);
  });

  it("cannot submit an empty comment", async () => {
    await draft();

    act(() => {
      commentIcon()!.click();
    });
    expect(reworkButton()?.disabled).toBe(true);

    type(commentField(), "   ");
    expect(reworkButton()?.disabled).toBe(true);
  });
});
