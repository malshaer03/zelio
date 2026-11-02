import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { ORCHESTRATOR_PROMPT } from "../src/orchestrator/prompt.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import type { PlanningQuestion } from "../src/orchestrator/types.js";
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

  it("tells the person the drafts are theirs once the agent creates one", () => {
    expect(ORCHESTRATOR_PROMPT).toContain("Added it to your drafts.");
    expect(ORCHESTRATOR_PROMPT).toContain("These are drafts, not tickets");
    // The surface is the door's business: the panel has a drafts button, the
    // new-task wizard shows the card in the dialog. Naming one of them is wrong
    // in the other. The model does not get to pick.
    expect(ORCHESTRATOR_PROMPT).not.toContain("drafts icon");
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
        // Legacy string form on purpose: the route coerces it, so an injected
        // planner cannot smuggle a shape the panel cannot render.
        questions: [
          "Should the export live on the board or in a ticket?",
        ] as unknown as PlanningQuestion[],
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
        plan: { cards: unknown[]; questions: PlanningQuestion[] };
      };
    };

    expect(body.conversation.plan.cards).toEqual([]);
    expect(body.conversation.plan.questions.map((question) => question.text)).toEqual([
      "Should the export live on the board or in a ticket?",
    ]);
    // The transcript is the prose. The question is drawn as a card from the
    // plan, so it is not also pasted into the message.
    expect(body.conversation.messages.map((message) => message.content)).toEqual([
      "I want a way to get the board data out, maybe CSV?",
      "The export surface is the open question.",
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

describe("the drafts button's pulse", () => {
  const styles = readFileSync(new URL("../src/web/styles.css", import.meta.url), "utf8");

  it("sits still when the draft set has been seen", () => {
    const html = renderToStaticMarkup(
      createElement(DraftsButton, { count: 2, unseen: false, onOpen: () => undefined }),
    );

    expect(html).not.toContain("drafts-pulse");
    expect(html).not.toContain("data-unseen");
  });

  it("pulses an unseen arrival and keeps the dot as the lasting signal", () => {
    const html = renderToStaticMarkup(
      createElement(DraftsButton, {
        count: 1,
        unseen: true,
        version: "draft-1",
        onOpen: () => undefined,
      }),
    );

    expect(html).toContain("drafts-pulse");
    expect(html).toContain('data-unseen="true"');
  });

  it("runs the pulse once for 400ms and drops it under reduced motion", () => {
    const rule = styles.match(/@utility drafts-pulse\s*\{[^}]*\}/)?.[0] ?? "";

    expect(rule).toContain("zelio-drafts-pulse 400ms");
    expect(rule).not.toContain("infinite");
    expect(styles).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.drafts-pulse\s*\{\s*animation:\s*none/,
    );
  });
});
