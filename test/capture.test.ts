import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Conversation, DraftCard, Plan, PlanningQuestion } from "../src/orchestrator/types.js";
import { ZelioDb } from "../src/db/db.js";
import { MAX_IMAGE_BYTES, MAX_MESSAGE_CHARS } from "../src/limits.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import {
  answerPayload,
  isTextEntry,
  pickImages,
  picksPayload,
  recommendedAnswers,
  SKIP_ANSWER,
} from "../src/web/lib/capture.js";
import { checkSpecGaps, createApi } from "../src/web/lib/api.js";
import { CardSheet, NewTaskDialog, QuestionStep } from "../src/web/components/new-task.js";
import { CardRow, PlanningQuestions } from "../src/web/components/plan-panel.js";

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

const draft = (over: Partial<DraftCard> = {}): DraftCard => ({
  id: "c1",
  title: "Weekly digests",
  goal: "Digests are weekly.",
  out_of_scope: "Daily digests.",
  acceptance: "One digest exists for the week that was.",
  likely_files: ["src/digest.ts"],
  rationale: "You said weekly.",
  assumed: ["goal: assumed one digest per week, not per user"],
  decided: [],
  ...over,
});

const wizard = (over: Partial<Parameters<typeof NewTaskDialog>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(NewTaskDialog, {
      busy: false,
      status: null,
      indexing: false,
      // A turn comes back with the session it landed in, never with panel state:
      // the wizard's conversation is not the chat the panel shows.
      onStart: async () => ({ id: "s1", plan: null }),
      onAnswer: async () => ({ id: "s1", plan: null }),
      onConfirm: async () => undefined,
      onQuick: async () => undefined,
      onDiscard: async () => undefined,
      onUpload: async () => ".zelio/attachments/x.png",
      onClose: () => undefined,
      onHide: () => undefined,
      // Dictation is local and optional: the wizard renders without a server,
      // and the button is the only part of it that talks to one.
      dictation: {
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
      },
      ...over,
    }),
  );

describe("the new-task wizard", () => {
  it("hides dictation on mobile while retaining it on desktop", () => {
    expect(wizard()).toMatch(/class="hidden md:inline-flex"[^>]*>\s*<button/);
  });
  it("opens on a description, not a title", () => {
    const html = wizard();

    // The wizard is where the person stays, so step one is what they want, in
    // their own words. Nothing else is asked here: the planner writes the rest.
    expect(html.match(/<textarea/g) ?? []).toHaveLength(1);
    // The only input on the step is the hidden file picker behind the attach
    // button; there is no title field to fill in.
    const inputs = html.match(/<input[^>]*>/g) ?? [];
    expect(inputs.every((input) => input.includes('type="file"') && input.includes("hidden"))).toBe(
      true,
    );
    expect(html).toContain('aria-label="Describe the task"');
    expect(html).toContain('rows="6"');
    expect(html).not.toContain("Shift+Enter for a new line");
    expect(html).not.toContain(">Dictate</span>");
    expect(html).toContain("New task");
  });

  it("lets the description be as long as a message, not as long as a title", () => {
    const html = wizard();

    // The cap is the route's cap: a box that accepts more than the server takes
    // is a sentence that dies on Enter.
    expect(html).toContain(`maxLength="${MAX_MESSAGE_CHARS}"`);
    expect(html).not.toContain('maxLength="120"');
  });

  it("keeps attachment, voice, and thinking controls without Quick", () => {
    const html = wizard();

    expect(html).not.toContain(">Quick</button>");
    expect(html).toContain('aria-label="Attach a screenshot"');
    expect(html).toContain('aria-label="Dictate the description"');
    // No resolved default reached this dialog, so the chip names the harness's choice.
    expect(html).toMatch(/aria-label="Planner: [^"]+, harness(?:'|&#x27;)s choice of model"/);
    expect(html).toContain('aria-label="Planner effort: High"');
  });

  it("knows when a keystroke belongs to something else", () => {
    expect(isTextEntry({ tagName: "INPUT", isContentEditable: false })).toBe(true);
    expect(isTextEntry({ tagName: "TEXTAREA", isContentEditable: false })).toBe(true);
    expect(isTextEntry({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTextEntry({ tagName: "DIV", isContentEditable: false })).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });
});

const step = (over: Partial<Parameters<typeof QuestionStep>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(QuestionStep, {
      question: questions[0]!,
      pick: undefined,
      onPick: () => undefined,
      onTyped: () => undefined,
      onNext: () => undefined,
      ...over,
    }),
  );

describe("one question in the wizard", () => {
  it("offers the planner's options, each with its cost", () => {
    const html = step();

    expect(html).toContain("Reuse the existing table");
    expect(html).toContain("+40 lines, db.ts, backfill test");
    expect(html).toContain("Recommended");
    // Derived answers say where they came from; guesses say they are guesses.
    expect(html).toContain("src/db/db.ts:88 already has digests");
  });

  it("offers the numbers, because they are the shortcut", () => {
    const html = step();

    // `1`–`9` pick an option, so the number has to be on screen to be one.
    expect(html).toContain(">1</kbd>");
    expect(html).toContain(">2</kbd>");
    expect(html).not.toContain(">3</kbd>");
  });

  it("puts the answer box beside the options rather than behind one", () => {
    const html = step();

    // A person with an answer the planner did not think of should not have to
    // find a door: the field is there, saying "or".
    expect(html).toContain("or say it in your own words");
    expect(html).toContain('aria-label="Your answer"');
    expect(html).not.toContain("Something else — type it");
    // Empty and undecorated until it is used.
    expect(html).toContain('value=""');
  });

  it("marks the box instead of an option when the person typed", () => {
    const typed = step({ pick: { text: "a third table" } });

    expect(typed).toContain('value="a third table"');
    // One answer, not two: typing clears the clicked option.
    expect(typed).not.toContain('aria-pressed="true"');
    expect(step({ pick: { optionId: "q1o1" } })).toContain('aria-pressed="true"');
  });

  it("fills the picked option, and only the picked option", () => {
    const picked = step({ pick: { optionId: "q1o1" } });

    // A fill is what makes a chosen row readable at a glance, so it has to be
    // on the row that says it is pressed and nowhere else.
    const row = picked.match(/<button[^>]*aria-pressed="true"[^>]*>/)?.[0] ?? "";
    expect(row).toContain("bg-picked");
    expect(picked.split("bg-picked").length - 1).toBe(1);

    // Undecided rows keep the plain white surface they always had.
    expect(step()).not.toContain("bg-picked");
    expect(step()).toContain("border-line bg-surface");
  });

  it("fills nothing when the answer is typed or the pick is stale", () => {
    const typed = step({ pick: { text: "a third table" } });

    expect(typed).not.toContain('aria-pressed="true"');
    expect(typed).not.toContain("bg-picked");

    // The wizard clears picks when new questions arrive, so a pick naming an
    // option this question does not have must not light up any row.
    const stale = step({ pick: { optionId: "q2o1" } });
    expect(stale).not.toContain('aria-pressed="true"');
    expect(stale).not.toContain("bg-picked");
  });
});

const sheet = (over: Partial<DraftCard> = {}) =>
  renderToStaticMarkup(
    createElement(CardSheet, {
      card: { ...draft(), ...over },
      index: 0,
      total: 1,
      onChange: () => undefined,
    }),
  );

describe("the card the planner wrote", () => {
  it("reads as one page, not a stack of labelled fields", () => {
    const html = sheet();

    // The title is the page's largest heading and the goal the paragraph
    // under it.
    expect(html).toMatch(/<h3[^>]*text-\[19px\][^>]*>/);
    expect(html).toContain("Weekly digests");
    expect(html).toContain("Digests are weekly.");

    // A rule, then the sections the person actually has to read.
    expect(html).toContain("<hr");
    for (const heading of ["Out of scope", "Acceptance", "Likely files"]) {
      expect(html).toContain(`>${heading}</h4>`);
    }
    expect(html).toContain("src/digest.ts");

    // Nothing is a form until a block is clicked: no inputs, no uppercase
    // field labels over the planner's own words.
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("uppercase");
    expect(html).not.toContain("Acceptance criteria");
  });

  it("says what a blank block is, rather than leaving a hole", () => {
    const html = sheet({ title: "", goal: "" });

    expect(html).toContain("Untitled card");
    expect(html).toContain("No goal yet");
  });

  it("keeps the assumption and the decision apart, and names what is missing", () => {
    const html = sheet({
      assumed: ["goal: assumed one digest per week"],
      decided: ["person chose Reuse the existing table"],
    });

    expect(html).toContain("assumed · goal: assumed one digest per week");
    expect(html).toContain("you chose · person chose Reuse the existing table");

    const gapped = sheet({ acceptance: "", likely_files: [] });
    expect(gapped).toContain("Needs acceptance criteria, likely files before it can run.");

    // A card with no heading cannot become a ticket either, so it is a gap.
    expect(sheet({ title: "" })).toContain("Needs a title before it can run.");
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

describe("a conversation stored before options existed", () => {
  it("still renders its question, with nothing to click", () => {
    const html = renderToStaticMarkup(
      createElement(PlanningQuestions, {
        questions: [{ id: "q1", text: "Which repo?", options: [], derived: false }],
        onAnswer: () => undefined,
        onSkip: () => undefined,
      }),
    );

    expect(html).toContain("Which repo?");
    // Nothing to pick means nothing to send; the composer is still there.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Send answers<\/button>/);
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
  it("answers every question with its recommendation for Quick", () => {
    const payload = recommendedAnswers(questions);

    expect(payload.answers).toEqual([
      { questionId: "q1", optionId: "q1o1" },
      { questionId: "q2", optionId: "q2o1" },
    ]);
    expect(payload.text).toContain("Reuse the existing table");
    expect(payload.text).toContain("Monday morning");
  });

  it("leaves a question without a recommendation unanswered", () => {
    const payload = recommendedAnswers([
      questions[0]!,
      {
        ...questions[1]!,
        options: questions[1]!.options.map((option) => ({ ...option, recommended: false })),
      },
    ]);

    expect(payload.answers).toEqual([{ questionId: "q1", optionId: "q1o1" }]);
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

  it("posts a description to the intent route", async () => {
    stub();
    const api = createApi("tok");
    const result = await api.newTask("  digests should be weekly  ");

    expect(result.id).toBe("c1");
    expect(calls).toEqual([
      {
        url: "/api/orchestrator/intent",
        body: { text: "digests should be weekly" },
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

const row = (card: DraftCard, gaps: string[] = []) =>
  renderToStaticMarkup(
    createElement(CardRow, {
      card,
      checked: false,
      gaps,
      onToggle: () => undefined,
      onChange: () => undefined,
      onRemove: () => undefined,
    }),
  );

describe("what the person decided on a draft", () => {
  it("draws the panel's card as the same page, tick and drop control kept", () => {
    const html = row(draft());

    expect(html).toContain('type="checkbox"');
    expect(html).toContain("Drop Weekly digests");
    expect(html).toMatch(/<h3[^>]*text-\[19px\][^>]*>/);
    expect(html).toContain("<hr");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("uppercase");
  });

  it("keeps a gapped card blocked, tick and all", () => {
    const gapped = draft({ title: "" });
    const html = row(gapped, checkSpecGaps(gapped));

    expect(html).toContain("missing a title.");
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*disabled/);
  });
  it("shows a decision beside the assumptions, and never as one of them", () => {
    const html = row(draft({ decided: ["person chose Reuse the existing table"] }));

    expect(html).toContain("You chose");
    expect(html).toContain("Reuse the existing table");
    expect(html).toContain("Decided for you");
    expect(html).toContain("assumed one digest per week");
  });

  it("still starts unchecked, because a decision is not an approval", () => {
    const html = row(draft({ decided: ["person chose Reuse the existing table"] }));
    const checkbox = html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0] ?? "";

    // The checkbox is permission to run, so an answer is not permission.
    expect(checkbox).not.toBe("");
    expect(checkbox).not.toContain("checked");
  });

  it("keeps the decision and the assumption apart in the served draft", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const planned: Plan = {
      reply: "",
      questions: [],
      cards: [draft({ decided: ["person chose Reuse the existing table"] })],
    };
    const app = createApp({ db, token, port: 7431, plan: async () => planned });

    const created = await app.request("http://127.0.0.1:7431/api/orchestrator/intent", {
      method: "POST",
      headers: {
        host: "127.0.0.1:7431",
        "x-zelio-token": token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: "weekly digests" }),
    });
    expect(created.status).toBe(200);
    const body = (await created.json()) as { conversation: { plan: Plan } };
    expect(body.conversation.plan.cards[0]!.decided).toEqual([
      "person chose Reuse the existing table",
    ]);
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

describe("an answer that was typed rather than clicked", () => {
  it("carries the words and no option id", () => {
    const payload = picksPayload(questions, { q1: { text: "  a third table, with a backfill  " } });

    expect(payload.answers).toEqual([{ questionId: "q1", text: "a third table, with a backfill" }]);
    expect(payload.text).toBe(
      "Reuse the digests table or add one? → a third table, with a backfill",
    );
  });

  it("prefers the clicked option over stale typing beside it", () => {
    const payload = picksPayload(questions, { q1: { optionId: "q1o1", text: "a third table" } });

    expect(payload.answers).toEqual([{ questionId: "q1", optionId: "q1o1" }]);
    expect(payload.text).not.toContain("a third table");
  });

  it("treats an empty box as no answer at all", () => {
    const payload = picksPayload(questions, { q1: { text: "   " }, q2: undefined });

    expect(payload.answers).toEqual([]);
    expect(payload.text).toBe(SKIP_ANSWER);
  });
});

describe("the wizard's turn carries its session", () => {
  const conversation: Conversation = { id: "s1", messages: [], plan: null };
  const calls: { url: string; body: unknown }[] = [];
  const original = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = original;
    calls.length = 0;
  });

  const stub = () => {
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(JSON.stringify({ conversation }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
  };

  it("names the session on every write after the first", async () => {
    stub();
    const api = createApi("tok");

    await api.send("reuse it", [{ questionId: "q1", optionId: "q1o1" }], "s1");
    await api.savePlan([], "s1");
    await api.planConfirmed({ created: 1, kept: 0 }, "s1");

    expect(calls.map((call) => call.body)).toEqual([
      { text: "reuse it", answers: [{ questionId: "q1", optionId: "q1o1" }], conversationId: "s1" },
      { cards: [], conversationId: "s1" },
      { created: 1, kept: 0, conversationId: "s1" },
    ]);
  });

  it("says nothing about a session when the panel is the caller", async () => {
    stub();
    const api = createApi("tok");

    await api.send("just thinking out loud");
    await api.savePlan([]);

    // The panel does not know or care which conversation it is in: the server
    // answers with the one that is on screen.
    for (const call of calls) expect(call.body).not.toHaveProperty("conversationId");
  });
});

const image = (name: string, type = "image/png") =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type });

describe("screenshots on their way into a task", () => {
  it("takes images and leaves everything else out", () => {
    const picked = pickImages(
      [image("a.png"), new File(["hello"], "notes.txt", { type: "text/plain" })],
      4,
    );
    expect(picked.files.map((file) => file.name)).toEqual(["a.png"]);
    expect(picked.error).toMatch(/only screenshots and images/);
  });

  it("fills the room it has and says why the rest did not fit", () => {
    const picked = pickImages([image("a.png"), image("b.png"), image("c.png")], 2);
    expect(picked.files.map((file) => file.name)).toEqual(["a.png", "b.png"]);
    expect(picked.error).toMatch(/2 at a time/);
  });

  it("refuses a picture bigger than the upload route would", () => {
    const huge = image("huge.png");
    Object.defineProperty(huge, "size", { value: MAX_IMAGE_BYTES + 1 });
    const picked = pickImages([huge], 4);
    expect(picked.files).toEqual([]);
    expect(picked.error).toMatch(/over 8 MB/);
  });

  it("has no room and says so when the strip is full", () => {
    const picked = pickImages([image("a.png")], 0);
    expect(picked.files).toEqual([]);
    expect(picked.error).toMatch(/remove a screenshot/);
  });
});
