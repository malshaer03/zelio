import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { percentile, summariseTurns } from "../src/metrics.js";
import type { PlannerTurn } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7402;
const HOST = `127.0.0.1:${PORT}`;
const FIXTURE = fileURLToPath(new URL("./fixtures/fake-harness.mjs", import.meta.url));

const post = (app: ReturnType<typeof createApp>, token: string, path: string, body: unknown) =>
  app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const get = (app: ReturnType<typeof createApp>, token: string, path: string) =>
  app.request(`http://${HOST}${path}`, { headers: { host: HOST, "x-zelio-token": token } });

const turn = (over: Partial<PlannerTurn> = {}): PlannerTurn => ({
  id: "t1",
  conversation_id: "c1",
  kind: "panel",
  mode: null,
  ok: true,
  error: null,
  duration_ms: 10_000,
  index_ms: 0,
  first_event_ms: 900,
  harness_ms: 9_000,
  tool_calls: 4,
  tool_errors: 0,
  turns: 0,
  explored: 0,
  tool_budget: 10,
  capped: null,
  prompt_chars: 4_000,
  output_chars: 1_000,
  questions: 0,
  cards: 1,
  started_at: "2026-11-02T10:00:00.000Z",
  ...over,
});

describe("measuring a turn from the process", () => {
  it("counts the tools, the failures and the wait, off the real path", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, harness: FIXTURE });

    const response = await post(app, token, "/api/orchestrator/intent", { text: "digests" });
    expect(response.status).toBe(200);

    const [recorded] = db.listPlannerTurns(1);
    expect(recorded).toBeDefined();
    // The wizard's door, on its own session.
    expect(recorded!.kind).toBe("task");
    expect(recorded!.mode).toBe("new-task");
    expect(recorded!.ok).toBe(true);
    // Everything here came from the subprocess, not from an assumption.
    expect(recorded!.tool_calls).toBe(2);
    expect(recorded!.tool_errors).toBe(1);
    // Two tools over three model calls: the planner did not batch this turn,
    // which is exactly what the round count is for.
    expect(recorded!.turns).toBe(3);
    expect(recorded!.explored).toBe(0);
    expect(recorded!.first_event_ms).not.toBeNull();
    expect(recorded!.duration_ms).toBeGreaterThan(0);
    expect(recorded!.prompt_chars).toBeGreaterThan(0);
    expect(recorded!.output_chars).toBeGreaterThan(0);
    expect(recorded!.index_ms).toBeGreaterThanOrEqual(0);
  });

  it("gives the wizard its own planner, and the panel the chat one", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, harness: FIXTURE });

    const reply = async (path: string, body: unknown) => {
      const response = await post(app, token, path, body);
      const json = (await response.json()) as { conversation: { plan: { reply: string } } };
      return json.conversation.plan.reply;
    };

    // The fixture reports the system prompt it was spawned with, so this is the
    // real path and not the injected planner. `mode` used to be dropped by the
    // wrapper: every real turn got the chat prompt, and only tests saw the
    // new-task one.
    expect(await reply("/api/orchestrator/intent", { text: "digests" })).toBe(
      "NEW_TASK_PROMPT|new-task-block",
    );
    expect(await reply("/api/orchestrator/messages", { text: "what is on the board?" })).toBe(
      "ORCHESTRATOR_PROMPT|no-block",
    );
  });

  it("still records a turn that failed, and says why", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    // A command that exits 1 without writing anything.
    const app = createApp({ db, token, port: PORT, harness: "false" });

    const response = await post(app, token, "/api/orchestrator/messages", { text: "hello" });
    // A bad gateway is the honest status: the board is fine, the harness is not.
    expect(response.status).toBe(502);

    const [recorded] = db.listPlannerTurns(1);
    expect(recorded!.ok).toBe(false);
    expect(recorded!.error).toBeTruthy();
    expect(recorded!.cards).toBe(0);
  });
});

describe("reading the log", () => {
  it("serves the aggregate by kind and by door", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    db.recordPlannerTurn(turn({ kind: "task", mode: "new-task", duration_ms: 40_000 }));
    db.recordPlannerTurn(turn({ duration_ms: 20_000, tool_calls: 2 }));
    const app = createApp({ db, token, port: PORT });

    const body = (await (await get(app, token, "/api/metrics")).json()) as {
      all: { count: number; p50Ms: number; avgToolCalls: number };
      task: { count: number; p50Ms: number };
      newTask: { count: number };
      recent: unknown[];
    };

    expect(body.all.count).toBe(2);
    expect(body.task).toMatchObject({ count: 1, p50Ms: 40_000 });
    expect(body.newTask.count).toBe(1);
    expect(body.recent).toHaveLength(2);
  });

  it("adds a summed token tile without changing the existing metrics fields", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = db.createTicket({ title: "A run with usage" });
    const first = db.startAgentRun(ticket.id);
    db.finishAgentRun(first.id, {
      state: "completed",
      exit_code: 0,
      git_status: null,
      git_diff: null,
      error: null,
      input_tokens: 120,
      output_tokens: 30,
    });
    const second = db.startAgentRun(ticket.id);
    db.finishAgentRun(second.id, {
      state: "completed",
      exit_code: 0,
      git_status: null,
      git_diff: null,
      error: null,
      input_tokens: 80,
      output_tokens: null,
    });
    db.recordPlannerTurn(turn());

    const body = (await (
      await get(createApp({ db, token, port: PORT }), token, "/api/metrics")
    ).json()) as {
      all: { count: number; p50Ms: number };
      tokens: { input: number; output: number; total: number };
    };

    expect(body.tokens).toEqual({ input: 200, output: 30, total: 230 });
    // The payload it returned before is still there, unchanged in shape.
    expect(body.all).toMatchObject({ count: 1, p50Ms: 10_000 });
  });

  it("reports the newest turn first", () => {
    const db = new ZelioDb(":memory:");
    db.recordPlannerTurn(turn({ started_at: "2026-11-02T10:00:00.000Z" }));
    db.recordPlannerTurn(turn({ started_at: "2026-11-02T11:00:00.000Z" }));

    expect(db.listPlannerTurns().map((item) => item.started_at)).toEqual([
      "2026-11-02T11:00:00.000Z",
      "2026-11-02T10:00:00.000Z",
    ]);
  });

  it("goes with the board when the board is reset", () => {
    const db = new ZelioDb(":memory:");
    db.recordPlannerTurn(turn());

    db.reset();

    // A measurement of a turn whose tickets are gone would outlive its subject.
    expect(db.listPlannerTurns()).toEqual([]);
  });
});

describe("the numbers themselves", () => {
  it("uses percentiles, so one slow turn does not describe the rest", () => {
    const turns = [
      turn({ id: "a", duration_ms: 10_000 }),
      turn({ id: "b", duration_ms: 12_000 }),
      turn({ id: "c", duration_ms: 14_000 }),
      turn({ id: "d", duration_ms: 180_000 }),
    ];
    const summary = summariseTurns(turns);

    expect(summary.p50Ms).toBe(12_000);
    expect(summary.p90Ms).toBe(180_000);
    expect(summary.avgToolCalls).toBe(4);
  });

  it("keeps failed turns in the count and out of nothing else", () => {
    const summary = summariseTurns([turn({ ok: false }), turn({ id: "b", duration_ms: 20_000 })]);

    expect(summary.count).toBe(2);
    expect(summary.failed).toBe(1);
  });

  it("says how many rounds the tools were paid for", () => {
    // Ten calls over five rounds is a turn that batched; ten over ten is one
    // that did not. Old rows have no round count and must not read as zero.
    const summary = summariseTurns([
      turn({ id: "a", tool_calls: 6, turns: 2, explored: 1 }),
      turn({ id: "b", tool_calls: 4, turns: 3, explored: 0 }),
      turn({ id: "old", tool_calls: 8, turns: 0 }),
    ]);

    expect(summary.avgTurns).toBe(3);
    expect(summary.callsPerRound).toBe(2);
    expect(summary.avgExplored).toBe(0.5);
    expect(summary.uncounted).toBe(1);
  });

  it("treats an empty log as zeros, not as a crash", () => {
    expect(summariseTurns([])).toEqual({
      count: 0,
      failed: 0,
      p50Ms: 0,
      p90Ms: 0,
      p50FirstEventMs: null,
      avgToolCalls: 0,
      avgTurns: 0,
      callsPerRound: 0,
      avgExplored: 0,
      uncounted: 0,
      capped: 0,
      avgIndexMs: 0,
    });
    expect(percentile([], 0.5)).toBe(0);
  });
});
