// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DraftCard, Plan } from "../src/orchestrator/types.js";
import { NewTaskDialog } from "../src/web/components/new-task.js";
import { PlanPanel } from "../src/web/components/plan-panel.js";
import { BoardModeProvider, type BoardModeValue } from "../src/web/lib/board-mode.js";

const online: BoardModeValue = {
  offline: false,
  lastSeen: null,
  lastUpdated: null,
  versionMismatch: false,
  canWrite: true,
  remote: false,
};

const card = (over: Partial<DraftCard> = {}): DraftCard => ({
  id: "c1",
  title: "Weekly digests",
  goal: "Digests are weekly.",
  out_of_scope: "Daily digests.",
  acceptance: "One digest exists for the week that was.",
  likely_files: ["src/digest.ts"],
  rationale: "You said weekly.",
  assumed: [],
  decided: [],
  ...over,
});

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

const plan = (cards: DraftCard[]): Plan => ({
  reply: "Here is what I would run.",
  questions: [],
  cards,
});

const click = (element: Element | null) => {
  if (!element) throw new Error("nothing to click");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  act(() => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const block = (name: string, index = 0) =>
  document.querySelectorAll<HTMLElement>(`[data-spec-block="${name}"]`)[index] ?? null;

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  ) ?? null;

describe("a ready spec in the new-task review stage", () => {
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

  const open = async (cards: DraftCard[]) => {
    const onConfirm = vi.fn(async () => undefined);
    const element: ReactElement = createElement(BoardModeProvider, {
      value: online,
      children: createElement(NewTaskDialog, {
        busy: false,
        status: null,
        indexing: false,
        onStart: async () => ({ id: "s1", plan: plan(cards) }),
        onAnswer: async () => ({ id: "s1", plan: plan(cards) }),
        onConfirm,
        onQuick: async () => undefined,
        onDiscard: async () => undefined,
        onUpload: async () => ".zelio/attachments/x.png",
        onClose: () => undefined,
        onHide: () => undefined,
        dictation,
      }),
    });

    await act(async () => {
      root.render(element);
    });

    // The person's own door in: a sentence, then Enter.
    const description = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Describe the task"]',
    );
    if (!description) throw new Error("no description field");
    type(description, "weekly digests");
    await act(async () => {
      description.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    return onConfirm;
  };

  it("reads as a page until one block is clicked", async () => {
    await open([card()]);

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute("data-stage")).toBe("review");

    // The page: the title as its biggest heading, the goal as a paragraph, a
    // rule, then the headed sections.
    expect(dialog?.querySelector("h3")?.textContent).toBe("Weekly digests");
    expect(dialog?.textContent).toContain("Digests are weekly.");
    expect(dialog?.querySelector("hr")).not.toBeNull();
    for (const heading of ["Out of scope", "Acceptance", "Likely files"]) {
      expect(
        [...(dialog?.querySelectorAll("h4") ?? [])].some((line) => line.textContent === heading),
      ).toBe(true);
    }

    // Nothing is a field yet, and the page carries no uppercase labels.
    expect(dialog?.querySelector("input, textarea")).toBeNull();
    expect(dialog?.innerHTML).not.toContain("uppercase");

    // One click turns one block into an edit and leaves the rest as sentences.
    click(block("goal"));
    const goal = dialog?.querySelector<HTMLTextAreaElement>('textarea[aria-label="goal"]');
    expect(goal).not.toBeNull();
    expect(dialog?.querySelector('[aria-label="title"]')).toBeNull();
    expect(dialog?.querySelector('textarea[aria-label="acceptance"]')).toBeNull();

    // Escaping the field puts the page back.
    act(() => {
      goal?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(dialog?.querySelector("textarea")).toBeNull();
    expect(dialog?.textContent).toContain("Digests are weekly.");
  });

  it("confirms with the words typed into the block, not the planner's", async () => {
    const onConfirm = await open([card()]);

    click(block("goal"));
    type(
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="goal"]')!,
      "Digests are weekly and go out on Monday.",
    );

    click(button("Confirm"));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    const [session, cards] = onConfirm.mock.calls[0] as unknown as [string, DraftCard[], string[]];
    expect(session).toBe("s1");
    expect(cards[0]!.goal).toBe("Digests are weekly and go out on Monday.");
    // Only the edited block left the page: the rest is still the planner's.
    expect(cards[0]!.acceptance).toBe("One digest exists for the week that was.");
  });

  it("shows the planner's facts and lets the person correct them", async () => {
    const onConfirm = await open([
      card({ context: ["src/digest.ts:12 — the cron writes on Monday"] }),
    ]);

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Context");
    expect(dialog?.textContent).toContain("src/digest.ts:12");

    click(block("context"));
    const area = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="context"]');
    expect(area).not.toBeNull();
    type(area!, "src/digest.ts:20 — the cron writes on Monday\nsrc/digest.ts:30 — reuse weekly()");

    click(button("Confirm"));
    const [, cards] = onConfirm.mock.calls[0] as unknown as [string, DraftCard[], string[]];
    expect(cards[0]!.context).toEqual([
      "src/digest.ts:20 — the cron writes on Monday",
      "src/digest.ts:30 — reuse weekly()",
    ]);
  });

  it("shows the checks as label and command lines", async () => {
    await open([
      card({ verify: [{ label: "digest test", command: "pnpm test test/digest.test.ts" }] }),
    ]);

    expect(block("verify")?.textContent).toBe("digest test | pnpm test test/digest.test.ts");
  });

  it("says the board cannot verify a ticket with no checks", async () => {
    await open([card()]);

    expect(block("verify")?.textContent).toBe("No checks yet — the board can't verify this ticket");
  });

  it("saves the typed checks, parsed, when the block is left", async () => {
    const onConfirm = await open([card()]);

    click(block("verify"));
    const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="verify"]')!;
    type(
      field,
      [
        "digest test | pnpm test test/digest.test.ts",
        "pnpm vitest run test/digest-weekly-send.test.ts",
        "",
        "  Typecheck  |  pnpm typecheck  ",
      ].join("\n"),
    );
    act(() => {
      field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    click(button("Confirm"));
    const [, cards] = onConfirm.mock.calls[0] as unknown as [string, DraftCard[], string[]];
    expect(cards[0]!.verify).toEqual([
      { label: "digest test", command: "pnpm test test/digest.test.ts" },
      // No separator: the whole line is the command, its first 40 characters the label.
      {
        label: "pnpm vitest run test/digest-weekly-send.",
        command: "pnpm vitest run test/digest-weekly-send.test.ts",
      },
      { label: "Typecheck", command: "pnpm typecheck" },
    ]);
  });

  it("still names a missing title or acceptance, and keeps confirm blocked", async () => {
    await open([card({ title: "", acceptance: "  " })]);

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Needs a title, acceptance criteria before it can run.",
    );
    expect(button("Confirm")?.disabled).toBe(true);
  });
});

describe("a ready spec in the panel's review dialog", () => {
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

  const open = async (cards: DraftCard[]) => {
    const onConfirm = vi.fn(async () => undefined);
    const element: ReactElement = createElement(PlanPanel, {
      messages: [],
      plan: plan(cards),
      busy: false,
      error: null,
      repo: null,
      status: null,
      onSend: () => undefined,
      onConfirm,
      onSavePlan: async () => undefined,
      onReset: () => undefined,
      onMinimize: () => undefined,
    });

    await act(async () => {
      root.render(element);
    });

    // The drafts counter is the way in, the same one the panel shows.
    click(document.querySelector('[aria-label^="Review "]'));

    return onConfirm;
  };

  it("keeps the tick, the drop control and the two boxes beside the page", async () => {
    await open([
      card({ decided: ["person chose the existing table"] }),
      card({ id: "c2", assumed: ["goal: assumed one digest per week"] }),
    ]);

    const dialog = document.querySelector('[aria-labelledby="draft-review-title"]');
    expect(dialog?.querySelectorAll('[data-spec-block="title"]').length).toBe(2);
    expect(dialog?.querySelectorAll("hr").length).toBe(2);
    expect(dialog?.querySelectorAll('input[type="checkbox"]').length).toBe(2);
    expect(dialog?.querySelector('[aria-label="Drop Weekly digests"]')).not.toBeNull();
    expect(dialog?.textContent).toContain("You chose");
    expect(dialog?.textContent).toContain("Decided for you");
  });

  it("confirms the typed block and leaves an unticked card out", async () => {
    const onConfirm = await open([card(), card({ id: "c2", title: "Digest emails" })]);

    click(block("acceptance", 0));
    type(
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="acceptance"]')!,
      "A digest exists every Monday.",
    );

    // Only the first card is permission to run.
    const boxes = document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    act(() => boxes[0]!.click());

    click(button("Confirm 1"));

    const [sent] = onConfirm.mock.calls[0] as unknown as [{ card: DraftCard; checked: boolean }[]];
    expect(sent.map((item) => [item.card.title, item.checked])).toEqual([
      ["Weekly digests", true],
      ["Digest emails", false],
    ]);
    expect(sent[0]!.card.acceptance).toBe("A digest exists every Monday.");
  });

  it("names a gap on the card and keeps its tick and confirm blocked", async () => {
    await open([card({ title: "" })]);

    const dialog = document.querySelector('[aria-labelledby="draft-review-title"]');
    expect(dialog?.textContent).toContain("Can't run yet — missing a title.");
    expect(dialog?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled).toBe(true);
    expect(button("Confirm")?.disabled).toBe(true);
  });
});
