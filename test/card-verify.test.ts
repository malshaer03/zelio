import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { cardVerify, rewritesFiles } from "../src/orchestrator/runtime.js";
import type { DraftCard, Plan } from "../src/orchestrator/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7437;
const HOST = `127.0.0.1:${PORT}`;

const card = (verify: DraftCard["verify"]): DraftCard => ({
  id: "",
  title: "Choose developer models automatically",
  goal: "The planner picks a developer model per card.",
  out_of_scope: "Pricing.",
  acceptance: "A drafted card carries a model; a card without one runs on the profile's model.",
  likely_files: ["src/orchestrator/types.ts"],
  rationale: "",
  assumed: [],
  decided: [],
  verify,
});

describe("what a card may use as a check", () => {
  it.each([
    "pnpm fmt",
    "pnpm run format",
    "npm run lint:fix",
    "pnpm exec oxlint --fix src",
    "prettier --write .",
    "pnpm exec oxfmt src/a.ts",
  ])("treats %s as a rewriter, not a check", (command) => {
    expect(rewritesFiles(command)).toBe(true);
  });

  it.each([
    "pnpm check",
    "pnpm fmt:check",
    "pnpm exec oxfmt --check .",
    "prettier --check .",
    "pnpm test test/fixed.test.ts",
    "pnpm --dir apps/api test test/relay.test.ts",
  ])("keeps %s", (command) => {
    expect(rewritesFiles(command)).toBe(false);
  });

  it("drops the workflow's own checks from a card", () => {
    expect(
      cardVerify(
        [
          { label: "tests", command: "pnpm test test/a.test.ts" },
          { label: "baseline", command: " pnpm check " },
        ],
        ["pnpm check"],
      ),
    ).toEqual([{ label: "tests", command: "pnpm test test/a.test.ts" }]);
  });
});

describe("a drafted card's verify list, through the new-task flow", () => {
  it("keeps only real checks the workflow does not already run", async () => {
    const db = new ZelioDb(":memory:");
    // This board's own In Progress workflow, as a person set it up.
    db.setStageWorkflow("in_progress", {
      checks: [
        { label: "fmt", command: "pnpm fmt" },
        { label: "lint", command: "pnpm lint:fix" },
        { label: "baseline", command: "pnpm check" },
      ],
      notes: "",
      askFirst: [],
    });
    const token = generateToken();
    const drafted: Plan = {
      reply: "Drafted.",
      questions: [],
      cards: [
        card([
          { label: "model tests", command: "pnpm test test/new-task-model.test.ts" },
          { label: "Format", command: "pnpm fmt" },
          { label: "Lint fixes", command: "pnpm lint:fix" },
          { label: "Repository baseline", command: "pnpm check" },
          { label: "write", command: "prettier --write src" },
        ]),
      ],
    };
    let turn = 0;
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: async () => {
        turn += 1;
        return turn === 1 ? { reply: "Looking.", questions: [], cards: [] } : drafted;
      },
    });

    const response = await app.request(`http://${HOST}/api/orchestrator/intent`, {
      method: "POST",
      headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
      body: JSON.stringify({ text: "let the planner pick the developer model" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { conversation: { plan: Plan } };

    expect(body.conversation.plan.cards[0]?.verify).toEqual([
      { label: "model tests", command: "pnpm test test/new-task-model.test.ts" },
    ]);
  });
});
