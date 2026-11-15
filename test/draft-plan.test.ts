import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { assignIds, buildPrompt, validatePlan } from "../src/orchestrator/runtime.js";
import type { DraftCard, Plan } from "../src/orchestrator/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { reworkMessage } from "../src/web/components/new-task.js";

const PORT = 7410;
const HOST = `127.0.0.1:${PORT}`;

const card = (over: Partial<DraftCard> = {}): DraftCard => ({
  id: "",
  title: "Widen the board columns",
  goal: "Columns get more horizontal room.",
  out_of_scope: "The docked plan panel.",
  acceptance: "Each column's rendered width is at least 300px.",
  likely_files: ["src/web/components/column.tsx"],
  rationale: "You said the board is cramped.",
  assumed: [],
  decided: [],
  ...over,
});

const plan = (cards: DraftCard[], over: Partial<Plan> = {}): Plan => ({
  reply: "",
  questions: [],
  cards,
  ...over,
});

describe("the draft on the table", () => {
  it("renders the stored cards into the next prompt, with their ids", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "and don't touch the token gate" }],
      "",
      plan([card({ id: "c2" })]),
    );

    expect(prompt).toContain("<draft-plan>");
    expect(prompt).toContain("id: c2");
    expect(prompt).toContain("Each column's rendered width is at least 300px.");
    expect(prompt).toContain("and don't touch the token gate");
  });

  it("says nothing when there is no draft to edit", () => {
    expect(buildPrompt([{ role: "user", content: "hello" }])).not.toContain("<draft-plan>");
  });

  it("flags two cards whose likely files overlap as unable to run in parallel", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "go" }],
      "",
      plan([
        card({ id: "c1", likely_files: ["src/db/db.ts", "src/web/App.tsx"] }),
        card({ id: "c2", likely_files: ["src/db/db.ts"] }),
      ]),
    );

    expect(prompt).toContain("FILES OVERLAP");
    expect(prompt).toContain("SAME FILES as c2: src/db/db.ts");
    expect(prompt).toContain("SAME FILES as c1: src/db/db.ts");
    expect(prompt).toContain("cannot run in parallel");
  });

  it("does not flag cards whose files are disjoint", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "go" }],
      "",
      plan([
        card({ id: "c1", likely_files: ["src/a.ts"] }),
        card({ id: "c2", likely_files: ["src/b.ts"] }),
      ]),
    );

    expect(prompt).not.toContain("FILES OVERLAP");
  });

  it("renders the questions the person has not answered yet", () => {
    const prompt = buildPrompt([{ role: "user", content: "emails should have digests" }], "", {
      reply: "",
      cards: [],
      questions: [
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
      ],
    });

    expect(prompt).toContain("Questions you asked");
    expect(prompt).toContain("Reuse the digests table or add one?");
    expect(prompt).toContain("src/db/db.ts:88 already has digests");
    expect(prompt).toContain("+40 lines, db.ts, backfill test");
  });

  it("renders what the person decided onto the card it belongs to", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "yes, reuse it" }],
      "",
      plan([
        card({
          id: "c1",
          decided: ["goal: person chose reuse the existing digests table"],
        }),
      ]),
    );

    expect(prompt).toContain("decided: goal: person chose reuse the existing digests table");
  });
});

describe("a comment on the draft", () => {
  it("reaches the prompt with the saved edit, the comment, and the rule to change only that", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: reworkMessage("split the UI from the API") }],
      "",
      plan([card({ id: "c1", acceptance: "300px wide, checked in DevTools." })]),
    );

    expect(prompt).toContain("<draft-plan>");
    expect(prompt).toContain("300px wide, checked in DevTools.");
    expect(prompt).toContain("Comment: split the UI from the API");
    expect(prompt).toContain("change only what the last message asks for");
  });
});

describe("the board the planner is shown", () => {
  it("renders accepted tickets, so a card that became a ticket is not proposed again", () => {
    const prompt = buildPrompt([{ role: "user", content: "add a search box" }], "", null, [
      { id: "T-1a2b3c4d", title: "Add a light/dark theme toggle", state: "todo" },
    ]);

    expect(prompt).toContain("<board>");
    expect(prompt).toContain("T-1a2b3c4d [todo] Add a light/dark theme toggle");
  });

  it("says nothing when the board is empty", () => {
    expect(buildPrompt([{ role: "user", content: "hello" }], "", null, [])).not.toContain(
      "<board>",
    );
  });
});

describe("card identity across turns", () => {
  const previous = plan([
    card({ id: "c1", title: "Widen the columns" }),
    card({ id: "c2", title: "Bump the card type size" }),
  ]);

  it("keeps the id the model echoed", () => {
    const next = assignIds(
      plan([card({ id: "c1", title: "Widen the columns", acceptance: "300px wide." })]),
      previous,
    );
    expect(next.cards[0]!.id).toBe("c1");
    expect(next.cards[0]!.acceptance).toBe("300px wide.");
  });

  it("keeps the id when the model forgets it but the title is the same card", () => {
    expect(
      assignIds(plan([card({ title: "Bump the card type size" })]), previous).cards[0]!.id,
    ).toBe("c2");
  });

  it("mints a new id for new work and never reuses a dropped card's id", () => {
    const next = assignIds(plan([card({ id: "c1" }), card({ title: "Something new" })]), previous);
    expect(next.cards.map((item) => item.id)).toEqual(["c1", "c3"]);
  });

  it("survives a draft stored before cards had ids", () => {
    const legacy = { ...card({ id: "c1" }), id: undefined } as unknown as DraftCard;
    const next = assignIds(plan([card()]), plan([legacy]));
    expect(next.cards[0]!.id).toBe("c1");
  });

  it("does not let two cards claim one id", () => {
    const next = assignIds(plan([card({ id: "c1" }), card({ id: "c1", title: "Copy" })]), previous);
    expect(new Set(next.cards.map((item) => item.id)).size).toBe(2);
  });
});

describe("asking and drafting in the same turn", () => {
  it("is allowed, so a discussion can keep its draft moving", () => {
    const mixed = plan([card({ id: "c1" })], {
      questions: [{ id: "q1", text: "Which column width?", options: [], derived: false }],
    });
    expect(validatePlan(mixed).cards).toHaveLength(1);
    expect(validatePlan(mixed).questions.map((question) => question.text)).toEqual([
      "Which column width?",
    ]);
  });
});

function post(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function put(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "PUT",
    headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function draftOnTheTable() {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({
    db,
    token,
    port: PORT,
    plan: async () => plan([card()], { reply: "One card." }),
  });
  await post(app, "/api/orchestrator/messages", token, { text: "the board is cramped" });
  return { app, token };
}

describe("edits made in the review sheet", () => {
  it("are saved on the draft, so the next turn reads the person's wording", async () => {
    const { app, token } = await draftOnTheTable();

    const response = await put(app, "/api/orchestrator/plan", token, {
      cards: [card({ id: "c1", acceptance: "300px wide, checked in DevTools." })],
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      conversation: { plan: Plan; messages: { content: string }[] };
    };
    expect(body.conversation.plan.cards[0]!.acceptance).toBe("300px wide, checked in DevTools.");
    // An edit is not a turn: it must not add a message to the transcript.
    expect(body.conversation.messages).toHaveLength(2);
  });

  it("clear a model the card's own harness does not list, and keep that harness", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => plan([card({ harness: "claude", model: "haiku" })], { reply: "One card." }),
      listModels: async (command) => ({
        models: command === "claude" ? ["haiku"] : ["gpt-a"],
        error: null,
      }),
    });
    await post(app, "/api/orchestrator/messages", token, { text: "the board is cramped" });

    const response = await put(app, "/api/orchestrator/plan", token, {
      cards: [card({ id: "c1", model: "gpt-a" })],
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { conversation: { plan: Plan } };
    expect(body.conversation.plan.cards[0]).toMatchObject({ harness: "claude" });
    expect(body.conversation.plan.cards[0]).not.toHaveProperty("model");
  });

  it("refuse a card that lost its id, rather than minting a new one", async () => {
    const { app, token } = await draftOnTheTable();
    const response = await put(app, "/api/orchestrator/plan", token, {
      cards: [card({ id: "", title: "Widen the board columns" })],
    });
    expect(response.status).toBe(409);
  });
});

describe("what the server hands to the next run", () => {
  it("passes the stored draft in, so the second turn edits the first turn's cards", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const seen: (Plan | null)[] = [];

    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async (_messages, _brief, draft) => {
        seen.push(draft);
        return plan([card()], { reply: "One card." });
      },
    });

    await post(app, "/api/orchestrator/messages", token, { text: "the board is cramped" });
    const second = await post(app, "/api/orchestrator/messages", token, {
      text: "don't touch the token gate",
    });

    expect(seen[0]).toBeNull();
    expect(seen[1]?.cards[0]?.id).toBe("c1");
    expect(seen[1]?.cards[0]?.acceptance).toBe("Each column's rendered width is at least 300px.");

    const body = (await second.json()) as { conversation: { plan: Plan } };
    // The id the model got told about is the id that comes back out.
    expect(body.conversation.plan.cards[0]!.id).toBe("c1");
  });

  it("passes the accepted tickets in, so an accepted card cannot come back", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const boards: { id: string; title: string; state: string }[][] = [];

    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async (_messages, _brief, _draft, board) => {
        boards.push(board);
        return plan([card()], { reply: "One card." });
      },
    });

    db.createTicket({
      title: "Add a light/dark theme toggle",
      goal: "Switch the board.",
      out_of_scope: "Everything else.",
      acceptance: "Toggling switches the colours.",
      likely_files: ["src/web/styles.css"],
    });

    await post(app, "/api/orchestrator/messages", token, { text: "add a search box" });

    expect(boards[0]).toHaveLength(1);
    expect(boards[0]![0]!.title).toBe("Add a light/dark theme toggle");
    expect(boards[0]![0]!.state).toBe("proposed");
  });
});
