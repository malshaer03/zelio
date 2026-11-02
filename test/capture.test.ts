import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Conversation, Plan, PlanningQuestion } from "../src/orchestrator/types.js";
import { answerPayload, isTextEntry, SKIP_ANSWER } from "../src/web/lib/capture.js";
import { createApi } from "../src/web/lib/api.js";
import { NewTaskDialog } from "../src/web/components/new-task.js";
import { PlanningQuestions } from "../src/web/components/plan-panel.js";

const questions: PlanningQuestion[] = [
  {
    id: "q1",
    text: "Reuse the digests table or add one?",
    derived: true,
    evidence: "src/db/db.ts:88 already has digests",
    options: [
      {
        id: "q1o1",
        label: "Reuse the existing table",
        cost: "+40 lines, db.ts, backfill test",
        recommended: true,
      },
      { id: "q1o2", label: "Add a second table", cost: "+120 lines", recommended: false },
    ],
  },
  {
    id: "q2",
    text: "Weekly on which day?",
    derived: false,
    options: [
      { id: "q2o1", label: "Monday morning", cost: "no extra work", recommended: true },
      { id: "q2o2", label: "Friday afternoon", cost: "no extra work", recommended: false },
    ],
  },
];

describe("one field, one title", () => {
  it("asks for the title and nothing else", () => {
    const html = renderToStaticMarkup(
      createElement(NewTaskDialog, { onSubmit: () => undefined, onClose: () => undefined }),
    );

    // One input, no textarea, no selects: a second field is how capture stops
    // being cheap.
    expect(html.match(/<input/g) ?? []).toHaveLength(1);
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<select");
    expect(html).toContain('aria-label="Task title"');
    expect(html).toContain('maxLength="120"');
  });

  it("knows when a keystroke belongs to something else", () => {
    expect(isTextEntry({ tagName: "INPUT", isContentEditable: false })).toBe(true);
    expect(isTextEntry({ tagName: "TEXTAREA", isContentEditable: false })).toBe(true);
    expect(isTextEntry({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTextEntry({ tagName: "DIV", isContentEditable: false })).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });
});

describe("the question cards", () => {
  it("shows each option with what it costs", () => {
    const html = renderToStaticMarkup(
      createElement(PlanningQuestions, {
        questions,
        onAnswer: () => undefined,
        onSkip: () => undefined,
      }),
    );

    expect(html).toContain("Reuse the digests table or add one?");
    expect(html).toContain("Add a second table");
    expect(html).toContain("+120 lines");
    expect(html).toContain("+40 lines, db.ts, backfill test");
  });

  it("marks the recommendation, and calls a guess a guess", () => {
    const html = renderToStaticMarkup(
      createElement(PlanningQuestions, {
        questions,
        onAnswer: () => undefined,
        onSkip: () => undefined,
      }),
    );

    // Derived: the evidence is named. Not derived: the label says whose taste
    // it is, because a guess dressed as evidence is how a person stops looking.
    expect(html).toContain("src/db/db.ts:88 already has digests");
    expect(html).toContain("my guess");
    expect(html).toContain("Recommended");
    expect(html).toContain(SKIP_ANSWER);
  });
});

describe("answering in one turn", () => {
  it("turns every chosen option into a single message", () => {
    const payload = answerPayload(questions, { q1: "q1o1", q2: "q2o2" });

    expect(payload.answers).toEqual([
      { questionId: "q1", optionId: "q1o1" },
      { questionId: "q2", optionId: "q2o2" },
    ]);
    expect(payload.text).toContain("Reuse the existing table");
    expect(payload.text).toContain("Friday afternoon");
  });

  it("says so plainly when nothing was chosen", () => {
    const payload = answerPayload(questions, {});

    expect(payload.answers).toEqual([]);
    expect(payload.text).toBe(SKIP_ANSWER);
  });

  it("ignores a choice that is not on the card any more", () => {
    const payload = answerPayload(questions, { q1: "gone", q2: "q2o1" });

    expect(payload.answers).toEqual([{ questionId: "q2", optionId: "q2o1" }]);
    expect(payload.text).not.toContain("Reuse");
  });
});

describe("the capture call", () => {
  const conversation: Conversation = { id: "c1", messages: [], plan: null };
  const calls: { url: string; body: unknown }[] = [];
  const original = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = original;
    calls.length = 0;
  });

  const stub = () => {
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
      const body = String(url).includes("/intent") ? { conversation } : { conversation };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
  };

  it("posts a title to the intent route", async () => {
    stub();
    const api = createApi("tok");
    const result = await api.newTask("  digests should be weekly  ");

    expect(result.id).toBe("c1");
    expect(calls).toEqual([
      {
        url: "/api/orchestrator/intent",
        body: { title: "digests should be weekly" },
      },
    ]);
  });

  it("sends one message with every answer attached", async () => {
    stub();
    const api = createApi("tok");
    const payload = answerPayload(questions, { q1: "q1o1" });
    await api.send(payload.text, payload.answers);

    expect(calls[0]!.url).toBe("/api/orchestrator/messages");
    expect(calls[0]!.body).toEqual({
      text: payload.text,
      answers: [{ questionId: "q1", optionId: "q1o1" }],
    });
  });

  it("sends a plain message when there is nothing to answer", async () => {
    stub();
    const api = createApi("tok");
    await api.send("just thinking out loud");

    expect(calls[0]!.body).toEqual({ text: "just thinking out loud" });
  });
});

describe("what the plan carries", () => {
  it("keeps decided separate from assumed", () => {
    const plan: Plan = {
      reply: "",
      questions: [],
      cards: [
        {
          id: "c1",
          title: "Weekly digests",
          goal: "Digests are weekly.",
          out_of_scope: "Daily.",
          acceptance: "One digest per week exists.",
          likely_files: ["src/digest.ts"],
          rationale: "You said weekly.",
          assumed: ["goal: assumed one per week, not per user"],
          decided: ["person chose Reuse the existing table"],
        },
      ],
    };

    expect(plan.cards[0]!.decided).not.toEqual(plan.cards[0]!.assumed);
  });
});
