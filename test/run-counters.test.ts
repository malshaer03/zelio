import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type AgentRunRecord, type Ticket } from "../src/db/db.js";
import { summariseRuns } from "../src/metrics.js";
import { wasteSignals } from "../src/run/retro.js";
import type { AgentAction, AgentEvent, AgentRun, AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7462;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function repo(): string {
  const dir = tempDir("zelio-count-repo-");
  execFileSync("git", ["-C", dir, "init", "-q", "-b", "main"], { env: GIT_ENV });
  writeFileSync(join(dir, "README.md"), "a repo\n");
  execFileSync("git", ["-C", dir, "add", "."], { env: GIT_ENV });
  execFileSync("git", ["-C", dir, "commit", "-qm", "init"], { env: GIT_ENV });
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function queued(db: ZelioDb): Ticket {
  const ticket = db.createTicket({
    title: "Add email digests",
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    likely_files: ["src/digest/"],
  });
  db.confirmTicket(ticket.id);
  return db.transition(ticket.id, "queued", { profile: "developer" });
}

function waitForRun(db: ZelioDb, ticketId: string) {
  return vi.waitFor(
    () => {
      const run = db.latestAgentRun(ticketId);
      if (!run || run.state === "running") {
        throw new Error(`run for ${ticketId} never settled`);
      }
      return run;
    },
    { timeout: 15_000, interval: 10 },
  );
}

function post(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

/** Three model calls, three tool calls, one of them a failure. */
async function* busyEvents(db: ZelioDb, ticketId: string): AsyncGenerator<AgentEvent> {
  for (let turn = 0; turn < 3; turn++) {
    yield { type: "turn" };
    yield {
      type: "tool_start",
      tool: "read",
      args: { path: "README.md" },
      label: "Reading README.md",
    };
    yield { type: "tool_end", tool: "read", isError: turn === 1 };
  }
  db.transition(ticketId, "review");
  yield { type: "settled" };
  yield { type: "exit", code: 0, stderr: "", timedOut: false };
}

describe("what a run actually did", () => {
  it("stores how many turns and calls it took, and how many failed", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);

    const runtime: AgentRuntime = {
      spawn(): AgentRun {
        return {
          aborted: false,
          abort() {},
          events: busyEvents(db, ticket.id),
        };
      },
    };

    const app = createApp({ db, token, port: PORT, repoRoot, runtime });
    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });

    const record = await waitForRun(db, ticket.id);
    expect(record.turns).toBe(3);
    expect(record.tool_calls).toBe(3);
    expect(record.failed_calls).toBe(1);

    // The detail view reads the stored row, so the counts reach the board too.
    const detail = await app.request(`http://${HOST}/api/tickets/${ticket.id}`, {
      headers: { host: HOST, "x-zelio-token": token },
    });
    const body = (await detail.json()) as {
      run: { tool_calls: number | null; failed_calls: number | null; turns: number | null };
    };
    expect(body.run.tool_calls).toBe(3);
    expect(body.run.failed_calls).toBe(1);
    expect(body.run.turns).toBe(3);
  });

  it("keeps counting calls after the trace has stopped growing", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);

    const runtime: AgentRuntime = {
      spawn(): AgentRun {
        return {
          aborted: false,
          abort() {},
          events: (async function* () {
            for (let call = 0; call < 20; call++) {
              yield { type: "turn" };
              yield {
                type: "tool_start",
                tool: "bash",
                args: { command: "pnpm test" },
                label: "Running pnpm test",
              };
              yield { type: "tool_end", tool: "bash", isError: false };
            }
            db.transition(ticket.id, "review");
            yield { type: "settled" };
            yield { type: "exit", code: 0, stderr: "", timedOut: false };
          })(),
        };
      },
    };

    const app = createApp({ db, token, port: PORT, repoRoot, runtime });
    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });

    const record = await waitForRun(db, ticket.id);
    expect(record.tool_calls).toBe(20);
    expect(record.turns).toBe(20);
  });
});

function action(index: number): AgentAction {
  return {
    id: `action-${index}`,
    tool: "bash",
    name: "Bash",
    detail: `command ${index}`,
    label: `Running command ${index}`,
    state: "done",
    startedAt: index,
  };
}

describe("the manager's waste signals", () => {
  it("names a run whose trace filled up, because the count is the run's own", () => {
    const trace = Array.from({ length: 12 }, (_, index) => action(index));
    // The trace is capped at twelve rows, so a stretch of twenty calls can only
    // be seen if the count is passed in; otherwise the signal is unreachable.
    expect(wasteSignals(trace, 1_000)).not.toContain("20 tool calls in one run");
    expect(wasteSignals(trace, 1_000, 20)).toContain("20 tool calls in one run");
  });

  it("says nothing about a short, clean run", () => {
    const trace = Array.from({ length: 4 }, (_, index) => action(index));
    expect(wasteSignals(trace, 1_000, 4)).toEqual([]);
  });
});

function runRecord(over: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return {
    id: "r",
    ticket_id: "T-1",
    attempt: 1,
    state: "completed",
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: "2026-01-01T00:02:00.000Z",
    exit_code: 0,
    git_status: null,
    git_diff: null,
    error: null,
    input_tokens: null,
    output_tokens: null,
    cost: null,
    turns: 10,
    tool_calls: 30,
    failed_calls: 2,
    workflow_stage: null,
    workflow: null,
    session_id: null,
    resume_count: 0,
    profile: "developer",
    ...over,
  };
}

describe("the run summary", () => {
  it("averages only the runs that were actually counted", () => {
    const summary = summariseRuns([
      runRecord(),
      runRecord({ id: "r2", state: "stalled", turns: null, tool_calls: null, failed_calls: null }),
    ]);

    expect(summary.count).toBe(2);
    expect(summary.completed).toBe(1);
    expect(summary.stalled).toBe(1);
    // One old row without counters must not drag the average toward zero.
    expect(summary.avgToolCalls).toBe(30);
    expect(summary.avgTurns).toBe(10);
    expect(summary.uncounted).toBe(1);
    expect(summary.p50Ms).toBe(120_000);
  });
});
