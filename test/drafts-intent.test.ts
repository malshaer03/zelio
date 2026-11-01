import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { ORCHESTRATOR_PROMPT } from "../src/orchestrator/prompt.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { DraftsButton } from "../src/web/components/plan-panel.js";

const PORT = 7430;
const HOST = `127.0.0.1:${PORT}`;

function post(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("the planner's drafting contract", () => {
  it("makes discussion the default and drafting an explicit next step", () => {
    expect(ORCHESTRATOR_PROMPT).toContain("## When to draft");
    expect(ORCHESTRATOR_PROMPT).toContain("Conversation is the default.");
    expect(ORCHESTRATOR_PROMPT).toContain("Do not create or change a draft until");
    expect(ORCHESTRATOR_PROMPT).toContain("Exploring, asking questions");
    expect(ORCHESTRATOR_PROMPT).toContain("cards: []");
  });

  it("tells the person where the drafts are once the agent does create one", () => {
    expect(ORCHESTRATOR_PROMPT).toContain(
      "Added it to your drafts — open the drafts icon to review it.",
    );
    expect(ORCHESTRATOR_PROMPT).toContain("These are drafts, not tickets");
  });
});

describe("a discussion turn", () => {
  it("records the answer and questions without creating drafts", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => ({
        reply: "The export surface is the open question.",
        questions: ["Should the export live on the board or in a ticket?"],
        cards: [],
      }),
    });

    const response = await post(app, "/api/orchestrator/messages", token, {
      text: "I want a way to get the board data out, maybe CSV?",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      conversation: {
        messages: { content: string }[];
        plan: { cards: unknown[]; questions: string[] };
      };
    };

    expect(body.conversation.plan.cards).toEqual([]);
    expect(body.conversation.plan.questions).toHaveLength(1);
    expect(body.conversation.messages.map((message) => message.content)).toEqual([
      "I want a way to get the board data out, maybe CSV?",
      "The export surface is the open question.\n\nShould the export live on the board or in a ticket?",
    ]);
  });
});

describe("the drafts button", () => {
  it("says Drafts, so the planner's sentence points at something visible", () => {
    const html = renderToStaticMarkup(
      createElement(DraftsButton, { count: 2, unseen: true, onOpen: () => undefined }),
    );

    expect(html).toContain("Drafts");
    expect(html).toContain("2");
    expect(html).toContain('aria-label="Review 2 drafts"');
    expect(html).toContain('title="Review drafts"');
  });

  it("stays out of the composer when there is nothing to review", () => {
    const html = renderToStaticMarkup(
      createElement(DraftsButton, { count: 0, unseen: false, onOpen: () => undefined }),
    );
    expect(html).toBe("");
  });
});
