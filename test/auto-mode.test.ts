// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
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

describe("Auto task mode", () => {
  it("is disabled without a description and confirms the planner draft as quick", async () => {
    const onConfirm = vi.fn(async () => undefined);
    mount(
      createElement(NewTaskDialog, {
        busy: false,
        status: null,
        indexing: false,
        onStart: async () => ({
          id: "s",
          plan: {
            reply: "draft",
            questions: [],
            cards: [
              {
                id: "c",
                title: "draft",
                goal: "goal",
                out_of_scope: "scope",
                acceptance: "acceptance",
                likely_files: ["a"],
                rationale: "",
                assumed: [],
                decided: [],
              },
            ],
          },
        }),
        onAnswer: async () => ({ id: "s", plan: null }),
        onConfirm,
        onDiscard: async () => undefined,
        onUpload: async () => "",
        onClose: () => undefined,
        dictation,
      }),
    );
    const button = container.querySelector<HTMLButtonElement>("button:not([aria-label])");
    const auto = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Auto",
    ) as HTMLButtonElement;
    expect(auto.disabled).toBe(true);
    type("Ship the widget");
    expect(auto.disabled).toBe(false);
    await act(async () => {
      auto.click();
    });
    expect(onConfirm).toHaveBeenCalledWith(
      "s",
      expect.arrayContaining([expect.objectContaining({ title: "Ship the widget" })]),
      [],
      { quick: true },
    );
    expect(button).toBeTruthy();
  });

  it("shows the prepare status sticker on Todo quick tickets", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({
      title: "Draft",
      goal: "",
      out_of_scope: "",
      acceptance: "",
      likely_files: [],
      quick: true,
    });
    db.transition(ticket.id, "todo");
    mount(
      createElement(TicketCard, {
        ticket: db.getTicket(ticket.id)! as unknown as Ticket,
        onOpen: () => undefined,
      }),
    );
    expect(container.textContent).toContain("Drafting");
    db.setPrepareError(ticket.id, "planner failed");
    act(() =>
      root.render(
        createElement(BoardModeProvider, {
          value: online,
          children: createElement(TicketCard, {
            ticket: db.getTicket(ticket.id)! as unknown as Ticket,
            onOpen: () => undefined,
          }),
        }),
      ),
    );
    expect(container.textContent).toContain("Needs you");
  });
});
