import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentAction } from "../src/run/types.js";
import {
  readRetroAnswer,
  reviewRunWithManager,
  wasteSignals,
  type RetroInput,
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
      allowTicketChecks: false,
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
    expect(applied?.workflow.allowTicketChecks).toBe(false);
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
