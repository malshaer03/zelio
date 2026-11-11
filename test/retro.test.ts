import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentAction, RunToolCall } from "../src/run/types.js";
import {
  cleanIssueText,
  commentActionsFor,
  readRetroAnswer,
  reviewRunWithManager,
  wasteSignalDetails,
  wasteSignals,
  type RetroInput,
  type RetroResult,
  type WasteSignal,
} from "../src/run/retro.js";
import { emptyWorkflow } from "../src/run/workflow.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/retro-harness.mjs", import.meta.url));

const action = (over: Partial<AgentAction> = {}): AgentAction => ({
  id: over.id ?? "a1",
  tool: "bash",
  name: "Bash",
  label: "Running pnpm fmt:check",
  detail: "pnpm fmt:check",
  state: "done",
  startedAt: 0,
  endedAt: 1000,
  ...over,
});

const refusal = (reader: string) =>
  `zelio: \`${reader}\` is blocked in the developer bash tool. Use the read tool for a file body.`;

const call = (over: Partial<RunToolCall> = {}): RunToolCall => ({
  seq: over.seq ?? 1,
  tool: "read",
  detail: "src/a.ts",
  path: "src/a.ts",
  state: "done",
  blocked: false,
  startedAt: 0,
  endedAt: 1,
  output: null,
  ...over,
});

describe("reading the full call history", () => {
  it("flags a file read three times with no edit in between", () => {
    const calls = [call({ seq: 1 }), call({ seq: 2 }), call({ seq: 3 })];
    const signals = wasteSignalDetails([], 0, calls);

    expect(signals).toContainEqual({
      text: "read src/a.ts 3 times with no edit in between",
      cause: "repo-instructions",
    });
  });

  it("starts the count again after an edit to that file", () => {
    const calls = [
      call({ seq: 1 }),
      call({ seq: 2 }),
      call({ seq: 3, tool: "edit", detail: "src/a.ts" }),
      call({ seq: 4 }),
      call({ seq: 5 }),
    ];
    expect(wasteSignals([], 0, calls).some((text) => text.includes("times with no edit"))).toBe(
      false,
    );
  });

  it("does not let a failed edit reset the count", () => {
    const calls = [
      call({ seq: 1 }),
      call({ seq: 2 }),
      call({ seq: 3, tool: "edit", state: "failed", output: "no match" }),
      call({ seq: 4 }),
    ];
    expect(wasteSignals([], 0, calls)).toContain("read src/a.ts 3 times with no edit in between");
  });

  it("names the command heads the guard refused and counts them", () => {
    const calls = [
      call({
        seq: 1,
        tool: "bash",
        detail: "cat src/a.ts",
        path: null,
        state: "failed",
        blocked: true,
        output: refusal("cat"),
      }),
      call({
        seq: 2,
        tool: "bash",
        detail: "sed -n 1,20p src/b.ts",
        path: null,
        state: "failed",
        blocked: true,
        output: refusal("sed"),
      }),
    ];
    const signals = wasteSignalDetails([], 0, calls);

    expect(signals).toContainEqual({
      text: "2 shell reads blocked by the guard (cat, sed)",
      cause: "repo-instructions",
    });
  });

  it("reads the length of the run from every call, not the twelve-row trace", () => {
    const calls = Array.from({ length: 25 }, (_, index) =>
      call({ seq: index + 1, path: null, detail: `pnpm test ${index}` }),
    );
    const signals = wasteSignalDetails(
      Array.from({ length: 12 }, (_, index) => action({ id: `t${index}` })),
      0,
      calls,
    );

    expect(signals).toContainEqual({ text: "25 tool calls in one run", cause: "zelio" });
  });

  it("keeps the old two-argument form working on the bounded trace", () => {
    const signals = wasteSignalDetails([
      action({ id: "a", detail: "pnpm exec oxfmt --check src/a.ts", state: "failed" }),
      action({ id: "b", detail: "pnpm exec oxfmt src/b.ts", state: "failed" }),
    ]);
    // Both failures are oxfmt runs, so the existing format-check signal fires too.
    expect(signals).toEqual([
      { text: "2 commands failed", cause: "repo-instructions" },
      { text: "format check failed 2 times", cause: "repo-instructions" },
    ]);
  });

  it("attributes a long run to zelio rather than to the repo", () => {
    const signals = wasteSignalDetails([], 130_000);
    expect(signals).toEqual([{ text: "run took 130s", cause: "zelio" }]);
  });
});

describe("deciding a run is worth reviewing", () => {
  it("stays quiet about a clean run that stopped when it was done", () => {
    expect(wasteSignals([action(), action({ id: "b", detail: "pnpm test" })], 30_000)).toEqual([]);
  });

  it("names the loop, not just the count", () => {
    const signals = wasteSignals(
      [
        action({ id: "a", detail: "pnpm exec oxfmt --check src/a.ts", state: "failed" }),
        action({ id: "b", detail: "pnpm exec oxfmt src/a.ts", state: "failed" }),
        action({ id: "c", detail: "pnpm exec oxfmt src/b.ts", state: "failed" }),
      ],
      20_000,
    );

    expect(signals.some((signal) => signal.includes("3 times"))).toBe(true);
    expect(signals).toContain("3 commands failed");
    expect(signals.some((signal) => signal.startsWith("format check failed"))).toBe(true);
  });

  it("treats a long, busy run as worth one look", () => {
    const many = Array.from({ length: 22 }, (_, index) =>
      action({ id: `a${index}`, detail: `pnpm test --run ${index}` }),
    );
    expect(wasteSignals(many, 130_000).some((signal) => signal.includes("22 tool calls"))).toBe(
      true,
    );
    expect(wasteSignals([], 130_000).some((signal) => signal.includes("took 130s"))).toBe(true);
  });
});

describe("reading the manager's answer", () => {
  it("takes the last fenced block and drops an empty proposal", () => {
    expect(
      readRetroAnswer(
        'thinking text\n```json\n{"notes":"Use fmt once.","evidence":["failed twice"]}\n```',
      ),
    ).toEqual({ notes: "Use fmt once.", evidence: ["failed twice"] });

    expect(readRetroAnswer('```json\n{"notes":null,"evidence":[]}\n```')).toBeNull();
    expect(readRetroAnswer("no block here")).toBeNull();
  });

  it("rejects prose that is not JSON and notes over the cap", () => {
    expect(readRetroAnswer("I would change the notes")).toBeNull();
    expect(readRetroAnswer(JSON.stringify({ notes: "x".repeat(1201), evidence: [] }))).toBeNull();
  });
});

describe("the manager pass", () => {
  it("returns a proposal from the harness", async () => {
    const input: RetroInput = {
      ticketId: "T-1",
      harness: "pi",
      state: "done",
      attempt: 1,
      durationMs: 90_000,
      actions: [action()],
      workflow: { ...emptyWorkflow(), notes: "Run fmt by hand." },
      signals: ["format check failed 2 times"],
    };

    await expect(reviewRunWithManager(input, { command: FIXTURE })).resolves.toEqual({
      notes: "Run pnpm fmt once before pnpm lint, not one file at a time.",
      evidence: ["oxfmt --check failed twice"],
    });
  });
});

describe("workflow suggestions in the database", () => {
  it("keeps a proposal pending until a person applies it, and only rewrites notes", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({ title: "Use the icon", likely_files: [] });
    db.setStageWorkflow("in_progress", {
      checks: [{ label: "unit", command: "pnpm test" }],
      notes: "Old notes.",
      askFirst: ["something only I can do"],
    });

    const suggestion = db.addWorkflowSuggestion({
      stage: "in_progress",
      ticket_id: ticket.id,
      evidence: ["oxfmt failed twice"],
      notes: "New notes.",
    });
    expect(suggestion).not.toBeNull();
    expect(db.listWorkflowSuggestions("in_progress")).toHaveLength(1);

    // The same proposal from another run is the same decision.
    expect(
      db.addWorkflowSuggestion({
        stage: "in_progress",
        ticket_id: ticket.id,
        evidence: [],
        notes: "New notes.",
      }),
    ).toBeNull();

    const applied = db.applyWorkflowSuggestion(suggestion!.id);
    expect(applied?.workflow.notes).toBe("New notes.");
    // Guardrails are the person's, not the manager's.
    expect(applied?.workflow.checks).toEqual([{ label: "unit", command: "pnpm test" }]);
    expect(applied?.workflow.askFirst).toEqual(["something only I can do"]);
    expect(db.listWorkflowSuggestions("in_progress")).toHaveLength(0);

    expect(db.applyWorkflowSuggestion(suggestion!.id)).toBeNull();
  });

  it("dismisses without touching the workflow", () => {
    const db = new ZelioDb(":memory:");
    db.setStageWorkflow("in_progress", { ...emptyWorkflow(), notes: "Old notes." });
    const suggestion = db.addWorkflowSuggestion({
      stage: "in_progress",
      ticket_id: "T-1",
      evidence: [],
      notes: "New notes.",
    })!;

    expect(db.dismissWorkflowSuggestion(suggestion.id)?.dismissed_at).toBeTruthy();
    expect(db.getStageWorkflow("in_progress").notes).toBe("Old notes.");
    expect(db.listWorkflowSuggestions("in_progress")).toHaveLength(0);
  });
});

describe("reading the fix prompt and the issue draft", () => {
  it("keeps a fix prompt and an issue beside the notes", () => {
    expect(
      readRetroAnswer(
        JSON.stringify({
          notes: "Run fmt once.",
          evidence: ["oxfmt failed twice"],
          fixPrompt: "Add to AGENTS.md: run fmt once before lint.",
          issue: { title: "Guard blocks cat", body: "1 shell read blocked by the guard" },
        }),
      ),
    ).toEqual({
      notes: "Run fmt once.",
      evidence: ["oxfmt failed twice"],
      fixPrompt: "Add to AGENTS.md: run fmt once before lint.",
      issue: { title: "Guard blocks cat", body: "1 shell read blocked by the guard" },
    });
  });

  it("still reads an answer with only notes and evidence", () => {
    const result = readRetroAnswer(
      JSON.stringify({ notes: "Run fmt once.", evidence: ["failed twice"] }),
    );
    expect(result).toEqual({ notes: "Run fmt once.", evidence: ["failed twice"] });
    expect(result).not.toHaveProperty("fixPrompt");
    expect(result).not.toHaveProperty("issue");
  });

  it("clips the fix prompt to 1200 characters and the issue to 120 and 2000", () => {
    const result = readRetroAnswer(
      JSON.stringify({
        notes: "Run fmt once.",
        evidence: [],
        fixPrompt: "x".repeat(1500),
        issue: { title: "t".repeat(200), body: "b".repeat(2500) },
      }),
    );
    expect(result?.fixPrompt?.length).toBe(1200);
    expect(result?.issue?.title.length).toBe(120);
    expect(result?.issue?.body.length).toBe(2000);
  });

  it("drops the words that name a path from the issue, and keeps the rest", () => {
    const result = readRetroAnswer(
      JSON.stringify({
        notes: "Run fmt once.",
        evidence: [],
        issue: {
          title: "Guard blocked src/a.ts reads",
          body: "Read ~/code/zelio/x.ts and C:\\Users\\me\\a.ts 3 times\nblocked by the guard",
        },
      }),
    );
    expect(result?.issue?.title).toBe("Guard blocked reads");
    expect(result?.issue?.body).toBe("Read and 3 times\nblocked by the guard");
    expect(result?.issue?.body).not.toMatch(/\//);
    expect(result?.issue?.body).not.toContain("~");
  });

  it("redacts credentials from the fix prompt and the issue", () => {
    const token = `ghp_${"a".repeat(30)}`;
    const result = readRetroAnswer(
      JSON.stringify({
        notes: "Run fmt once.",
        evidence: [],
        fixPrompt: `Use ${token} to push.`,
        issue: { title: "Token leak", body: `Saw ${token} in output` },
      }),
    );
    expect(result?.fixPrompt).not.toContain("ghp_");
    expect(result?.issue?.body).not.toContain("ghp_");
    expect(result?.issue?.body).toContain("***");
  });

  it("drops an issue with an empty title or a body that is only paths, and keeps the notes", () => {
    const result = readRetroAnswer(
      JSON.stringify({
        notes: "Run fmt once.",
        evidence: [],
        issue: { title: "", body: "fine" },
        fixPrompt: null,
      }),
    );
    expect(result).toEqual({ notes: "Run fmt once.", evidence: [] });
    expect(cleanIssueText("src/a.ts ~/b.ts", 2000)).toBe("");
  });
});

describe("choosing the actions a manager comment offers", () => {
  const repo: WasteSignal = {
    text: "read src/a.ts 3 times with no edit in between",
    cause: "repo-instructions",
  };
  const zelio: WasteSignal = { text: "20 tool calls in one run", cause: "zelio" };
  const result = (over: Partial<RetroResult> = {}): RetroResult => ({
    notes: "Run fmt once.",
    evidence: [],
    ...over,
  });

  it("keeps the reviewer's fix prompt when a repo-instructions signal exists", () => {
    expect(commentActionsFor(result({ fixPrompt: "Add: read once." }), [repo])).toEqual({
      workflows: true,
      fixPrompt: "Add: read once.",
    });
  });

  it("ignores a fix prompt and an issue when the evidence does not support them", () => {
    expect(
      commentActionsFor(
        result({ fixPrompt: "Add: read once.", issue: { title: "x", body: "y" } }),
        [zelio],
      ),
    ).toEqual({ workflows: true, issue: { title: "x", body: "y" } });
  });

  it("falls back to a template fix prompt built from the signals", () => {
    const actions = commentActionsFor(result(), [repo]);
    expect(actions.fixPrompt).toContain("In this repository's AGENTS.md or CLAUDE.md");
    expect(actions.fixPrompt).toContain(repo.text);
    expect(actions.fixPrompt).toContain("read a file once unless it changed");
    expect(actions.issue).toBeUndefined();
  });

  it("falls back to a template issue for a zelio signal, with generic text only", () => {
    const actions = commentActionsFor(result(), [
      zelio,
      { text: "read src/a.ts 3 times with no edit in between", cause: "repo-instructions" },
    ]);
    expect(actions.issue?.title).toBe("Agent run inefficiency: 20 tool calls in one run");
    expect(actions.issue?.body).toContain("- 20 tool calls in one run");
    expect(actions.issue?.body).not.toContain("src/a.ts");
    expect(actions.fixPrompt).toContain("src/a.ts");
  });

  it("offers no fix prompt or issue when there is nothing to support one", () => {
    expect(commentActionsFor(result(), [])).toEqual({ workflows: true });
  });
});
