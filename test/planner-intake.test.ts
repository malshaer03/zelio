import { describe, expect, it } from "vitest";

import { NEW_TASK_INTAKE_PROMPT, NEW_TASK_PROMPT } from "../src/orchestrator/new-task-prompt.js";
import {
  buildPrompt,
  normaliseResearchQuestions,
  parsePlan,
  renderResearch,
  runOrchestrator,
} from "../src/orchestrator/runtime.js";
import type { PlannerRequest, PlannerSession } from "../src/orchestrator/session.js";
import type { AgentEvent } from "../src/run/types.js";
import type { ResearchFinding } from "../src/orchestrator/types.js";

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

const finding = (overrides: Partial<ResearchFinding>): ResearchFinding => ({
  question: "Where does the digest send start?",
  answer: "src/mail/send.ts:12 starts it.",
  error: null,
  durationMs: 10,
  ...overrides,
});

describe("research questions from the intake", () => {
  it("tells the draft to trace every path that sets the reported behavior", () => {
    // The terminal setup and a stored profile row were both missed by a reading
    // that looked only for where the change belongs. Search ranks; it cannot
    // decide which path wins, so the draft is told to open each one.
    const text = renderResearch([finding({})]);
    expect(text).toContain("a CLI command, a stored row, a config file");
    expect(text).toContain("does not decide which of two paths wins");
    expect(text).toContain("never scope out one that could cause what the person reported");
  });

  it("tells the draft not to scope out a found cause or a part in another repository", () => {
    expect(NEW_TASK_PROMPT).toContain("Never exclude a path you found that could cause");
    expect(NEW_TASK_PROMPT).toContain("lives in a repository not on this board");
  });

  it("keeps valid questions, trims them, and caps the list at three", () => {
    const kept = normaliseResearchQuestions([
      { question: "  Where is the digest sent?  ", paths: [" src/mail ", ""] },
      { question: "Which test judges it?", paths: ["test/a.test.ts"] },
      { question: "What stores the cadence?" },
      { question: "A fourth question" },
    ]);
    expect(kept).toEqual([
      { question: "Where is the digest sent?", paths: ["src/mail"] },
      { question: "Which test judges it?", paths: ["test/a.test.ts"] },
      { question: "What stores the cadence?", paths: [] },
    ]);
  });

  it("drops entries that cannot be asked, and caps paths at six", () => {
    const long = "x".repeat(20_001);
    const kept = normaliseResearchQuestions([
      { question: "   " },
      { question: long, paths: ["src"] },
      "a bare string",
      null,
      ["an", "array"],
      { question: "Keep me", paths: ["1", "2", "3", "4", "5", "6", "7", "8"] },
    ]);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.question).toBe("Keep me");
    expect(kept[0]?.paths).toHaveLength(6);
    expect(normaliseResearchQuestions("nope")).toEqual([]);
  });

  it("reads research from the plan block, and omits the key when there is none", () => {
    const plan = parsePlan(
      fenced({
        reply: "Two areas.",
        questions: [],
        cards: [],
        research: [{ question: "Where does it start?", paths: ["src/a.ts"] }],
      }),
    );
    expect(plan.research).toEqual([{ question: "Where does it start?", paths: ["src/a.ts"] }]);

    const empty = parsePlan(fenced({ reply: "ok", questions: [], cards: [], research: [] }));
    expect("research" in empty).toBe(false);
    const absent = parsePlan(fenced({ reply: "ok", questions: [], cards: [] }));
    expect("research" in absent).toBe(false);
  });
});

describe("research findings in the draft prompt", () => {
  it("renders answers, failures and partial answers with their questions", () => {
    const text = renderResearch([
      finding({}),
      finding({ question: "Which test?", answer: "", error: "timed out after 60s" }),
      finding({ question: "What stores it?", answer: "db/digests.ts:4", error: "budget" }),
    ]);
    expect(text.startsWith("<research>")).toBe(true);
    expect(text).toContain("### Where does the digest send start?\nsrc/mail/send.ts:12 starts it.");
    expect(text).toContain("### Which test?\nFailed: timed out after 60s");
    expect(text).toContain("### What stores it?\ndb/digests.ts:4\n\n(Partial: budget)");
    expect(text).toContain("A quoted line is evidence for that line only.");
    expect(text.endsWith("</research>")).toBe(true);
  });

  it("renders nothing for no findings", () => {
    expect(renderResearch([])).toBe("");
  });

  it("places the findings after the board, only in the new-task door", () => {
    const messages = [{ role: "user" as const, content: "(new task) digests" }];
    const board = [{ id: "t1", title: "Existing", state: "todo" }];
    const prompt = buildPrompt(
      messages,
      "",
      null,
      board,
      null,
      "new-task",
      6,
      null,
      [],
      [finding({})],
    );
    expect(prompt).toContain("<research>");
    expect(prompt.indexOf("<research>")).toBeGreaterThan(prompt.indexOf("<board>"));
    expect(prompt.indexOf("<research>")).toBeLessThan(prompt.indexOf("<new-task>"));

    const panel = buildPrompt(
      messages,
      "",
      null,
      board,
      null,
      undefined,
      0,
      null,
      [],
      [finding({})],
    );
    expect(panel).not.toContain("<research>");
    expect(buildPrompt(messages, "", null, [], null, "new-task", 0, null, [], [])).not.toContain(
      "<research>",
    );
  });

  it("tells the draft how to verify changed-value handoffs in linked repos", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "(new task) change the setting" }],
      "",
      null,
      [],
      null,
      "new-task",
      0,
      null,
      [],
      [finding({})],
    );

    expect(prompt).toContain("A quoted line is evidence for that line only");
    expect(prompt).toContain("each handoff on the affected path");
    expect(prompt).toContain("including in a linked repo");
    expect(prompt).toContain("do not infer the path from citations or read unrelated files");
    expect(prompt).toContain("trace changed values through the affected path");
  });
});

describe("runOrchestrator by door", () => {
  it("runs the intake door with the intake prompt, its budget, and its research", async () => {
    const seen: PlannerRequest[] = [];
    const plan = await runOrchestrator({
      repoRoot: process.cwd(),
      messages: [{ role: "user", content: "(new task) add a search box" }],
      mode: "intake",
      planner: fakePlanner(
        fenced({
          reply: "Two areas to read.",
          questions: [],
          cards: [],
          research: [{ question: "Where is the board rendered?", paths: ["src/ui"] }],
        }),
        seen,
      ),
    });

    expect(seen[0]?.systemPrompt).toBe(NEW_TASK_INTAKE_PROMPT);
    expect(seen[0]?.noTools).toBe(true);
    expect(seen[0]?.prompt).toContain("<intake>");
    expect(plan.cards).toEqual([]);
    expect(plan.research).toEqual([
      { question: "Where is the board rendered?", paths: ["src/ui"] },
    ]);
  });

  it("runs the draft door with the draft prompt, six calls, and the findings", async () => {
    const seen: PlannerRequest[] = [];
    await runOrchestrator({
      repoRoot: process.cwd(),
      messages: [{ role: "user", content: "(new task) add a search box" }],
      mode: "new-task",
      research: [finding({})],
      planner: fakePlanner(fenced({ reply: "", questions: [], cards: [] }), seen),
    });

    expect(seen[0]?.systemPrompt).toBe(NEW_TASK_PROMPT);
    expect(seen[0]?.prompt).toContain('<budget tool-calls="6">');
    expect(seen[0]?.prompt).toContain("<research>");
  });

  it("falls back to the twelve-call draft when no scout returned an answer", async () => {
    const seen: PlannerRequest[] = [];
    await runOrchestrator({
      repoRoot: process.cwd(),
      messages: [{ role: "user", content: "(new task) add a search box" }],
      mode: "new-task",
      research: [finding({ answer: "", error: "timed out" }), finding({ answer: "  " })],
      planner: fakePlanner(fenced({ reply: "", questions: [], cards: [] }), seen),
    });

    expect(seen[0]?.prompt).toContain('<budget tool-calls="12">');
  });
});
