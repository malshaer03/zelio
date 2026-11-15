import { describe, expect, it } from "vitest";

import { OUTPUT_CONTRACT } from "../src/orchestrator/contract.js";
import {
  MAX_BRIEFED_MODELS,
  renderDeveloperRun,
  runOrchestrator,
} from "../src/orchestrator/runtime.js";
import type { PlannerRequest, PlannerSession } from "../src/orchestrator/session.js";
import type { DeveloperBrief } from "../src/orchestrator/types.js";
import type { AgentEvent } from "../src/run/types.js";

const fenced = (body: unknown) => "```json\n" + JSON.stringify(body) + "\n```";

/** A planner that answers with one block and records what it was asked. */
function fakePlanner(text: string, seen: PlannerRequest[]) {
  return (request: PlannerRequest): PlannerSession => {
    seen.push(request);
    const events: AgentEvent[] = [
      { type: "text", text },
      { type: "settled" },
      { type: "exit", code: 0, stderr: "", timedOut: false },
    ];
    return {
      events: (async function* () {
        for (const event of events) yield event;
      })(),
      steer: () => {},
      interrupt: () => {},
      prompt: () => {},
      close: () => {},
      abort: () => {},
      aborted: false,
    };
  };
}

const card = (title: string, extra: Record<string, unknown>) => ({
  title,
  goal: "A goal.",
  out_of_scope: "Nothing else.",
  acceptance: "It works.",
  likely_files: ["src/a.ts"],
  rationale: "",
  assumed: [],
  decided: [],
  ...extra,
});

const developer: DeveloperBrief = {
  harness: "codex",
  models: ["codex-small", "codex-big"],
  model: "codex-small",
  thinking: "low",
};

const draft = async (cards: unknown[], brief: DeveloperBrief | null, mode = "new-task") => {
  const seen: PlannerRequest[] = [];
  const plan = await runOrchestrator({
    repoRoot: process.cwd(),
    messages: [{ role: "user", content: "(new task) rework the scheduler lock" }],
    mode: mode as "new-task",
    developer: brief,
    planner: fakePlanner(fenced({ reply: "Drafted.", questions: [], cards }), seen),
  });
  return { plan, prompt: seen[0]?.prompt ?? "" };
};

describe("the planner picks each card's run model and effort", () => {
  it("is told the developer harness, its defaults, and the models it lists", async () => {
    const { prompt } = await draft([], developer);

    expect(prompt).toContain("<developer-run>");
    expect(prompt).toContain("`codex` harness");
    expect(prompt).toContain("Default model: codex-small. Default thinking: low.");
    expect(prompt).toContain("- codex-big");
  });

  it("keeps a listed model and the effort it chose, and drops a model the harness never listed", async () => {
    const { plan } = await draft(
      [
        card("Rework the lock", { model: "codex-big", thinking: "high" }),
        card("Rename the flag", { model: "gpt-imaginary", thinking: "low" }),
      ],
      developer,
    );

    expect(plan.cards[0]).toMatchObject({ model: "codex-big", thinking: "high" });
    expect(plan.cards[1]?.thinking).toBe("low");
    expect(plan.cards[1]).not.toHaveProperty("model");
  });

  it("names no model when the harness listed none", async () => {
    const empty = { ...developer, models: [] };
    const { plan, prompt } = await draft([card("Rework", { model: "codex-big" })], empty);

    expect(prompt).toContain("do not set `model` on any card");
    expect(plan.cards[0]).not.toHaveProperty("model");
  });

  it("runs each card on the harness the planner ran on, and checks its model against that harness", async () => {
    const onPlannerHarness: DeveloperBrief = {
      harness: "claude",
      models: ["haiku"],
      model: "",
      thinking: "low",
    };
    const { plan, prompt } = await draft(
      [
        card("Rework the lock", { model: "codex-big" }),
        card("Rename the flag", { model: "haiku" }),
      ],
      onPlannerHarness,
    );

    expect(prompt).toContain("`claude` harness");
    expect(plan.cards[0]).not.toHaveProperty("model");
    expect(plan.cards[0]?.harness).toBe("claude");
    expect(plan.cards[1]).toMatchObject({ model: "haiku", harness: "claude" });
  });

  it("names no harness on a card when the planner was given no developer brief", async () => {
    const { plan } = await draft([card("Rename the flag", {})], null);

    expect(plan.cards[0]).not.toHaveProperty("harness");
  });

  it("tells the intake nothing, since it does not size a run", async () => {
    expect(renderDeveloperRun("intake", developer)).toBe("");
    expect(renderDeveloperRun("new-task", null)).toBe("");
  });

  it("lists a long catalogue only up to the cap", () => {
    const many = Array.from({ length: MAX_BRIEFED_MODELS + 5 }, (_, i) => `p/m${i}`);
    const text = renderDeveloperRun("new-task", { ...developer, models: many });

    expect(text).toContain(`- p/m${MAX_BRIEFED_MODELS - 1}`);
    expect(text).not.toContain(`- p/m${MAX_BRIEFED_MODELS}\n`);
    expect(text).toContain("(5 more not listed)");
  });

  it("asks for an effort on every card and a model only from the list", () => {
    expect(OUTPUT_CONTRACT).toContain("Set it on every card.");
    expect(OUTPUT_CONTRACT).toContain("copied exactly from the list in `<developer-run>`");
  });

  it("prefers cheap or mid-tier models at every effort level", () => {
    expect(OUTPUT_CONTRACT).toContain(
      "pick the cheapest, fastest model that can reasonably handle the work",
    );
    expect(OUTPUT_CONTRACT).toContain("`haiku` for Claude, `luna` or `terra` for Codex");
    expect(OUTPUT_CONTRACT).toContain("including for `high` effort cards");
    expect(OUTPUT_CONTRACT).toContain("Do not escalate to strongest models such as Astra or Opus");
    expect(OUTPUT_CONTRACT).toContain(
      "When you cannot tell which listed model is cheaper or mid-tier, omit it.",
    );
  });
});
