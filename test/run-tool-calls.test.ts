import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { MAX_ACTION_OUTPUT, actionPath } from "../src/run/actions.js";

const call = (over: Partial<Parameters<ZelioDb["recordToolCall"]>[0]> = {}) => ({
  runId: over.runId ?? "run-1",
  tool: over.tool ?? "read",
  detail: over.detail ?? "src/a.ts",
  path: over.path === undefined ? "src/a.ts" : over.path,
  state: over.state ?? ("done" as const),
  blocked: over.blocked ?? false,
  startedAt: over.startedAt ?? 1,
  endedAt: over.endedAt ?? 2,
  output: over.output ?? null,
});

function withRun() {
  const db = new ZelioDb(":memory:");
  const ticket = db.createTicket({ title: "Keep the history", likely_files: [] });
  const run = db.startAgentRun(ticket.id);
  return { db, ticket, runId: run.id };
}

describe("persisting a run's tool calls", () => {
  it("lists calls in the order they ran, with path, blocked flag and output on failures only", () => {
    const db = new ZelioDb(":memory:");
    db.recordToolCall(call({ runId: "r", tool: "read", path: "src/a.ts" }));
    db.recordToolCall(
      call({
        runId: "r",
        tool: "bash",
        detail: "cat src/a.ts",
        path: null,
        state: "failed",
        blocked: true,
        output: "zelio: `cat` is blocked in the developer bash tool.",
      }),
    );
    db.recordToolCall(
      call({ runId: "r", tool: "bash", detail: "pnpm test", path: null, output: "noisy output" }),
    );

    const calls = db.listToolCalls("r");
    expect(calls.map((entry) => [entry.seq, entry.tool])).toEqual([
      [1, "read"],
      [2, "bash"],
      [3, "bash"],
    ]);
    expect(calls[0]).toMatchObject({
      path: "src/a.ts",
      state: "done",
      blocked: false,
      output: null,
    });
    expect(calls[1]).toMatchObject({ state: "failed", blocked: true });
    expect(calls[1]?.output).toContain("is blocked in the developer bash tool");
    // A passing call keeps no output, however much it printed.
    expect(calls[2]?.output).toBeNull();
    expect(db.listToolCalls("other-run")).toEqual([]);
  });

  it("clips a failed call's output to the trace's tail length", () => {
    const db = new ZelioDb(":memory:");
    db.recordToolCall(
      call({ runId: "r", state: "failed", output: `head ${"x".repeat(3_000)} tail` }),
    );
    const [entry] = db.listToolCalls("r");
    expect(entry?.output?.length).toBe(MAX_ACTION_OUTPUT);
    expect(entry?.output?.endsWith("tail")).toBe(true);
  });

  it("ignores calls past 500 per run without touching other runs", () => {
    const db = new ZelioDb(":memory:");
    for (let index = 0; index < 500; index += 1) {
      expect(db.recordToolCall(call({ runId: "busy", detail: `read ${index}` }))).toBe(true);
    }
    expect(db.recordToolCall(call({ runId: "busy", detail: "one too many" }))).toBe(false);
    expect(db.listToolCalls("busy")).toHaveLength(500);
    expect(db.listToolCalls("busy").at(-1)?.detail).toBe("read 499");

    expect(db.recordToolCall(call({ runId: "quiet" }))).toBe(true);
    expect(db.listToolCalls("quiet")).toHaveLength(1);
  });

  it("removes a ticket's call history when the ticket is deleted", () => {
    const { db, ticket, runId } = withRun();
    db.recordToolCall(call({ runId }));
    expect(db.listToolCalls(runId)).toHaveLength(1);

    db.deleteTicket(ticket.id);
    expect(db.listToolCalls(runId)).toEqual([]);
  });

  it("removes every run's call history on reset", () => {
    const { db, runId } = withRun();
    db.recordToolCall(call({ runId }));
    db.reset();
    expect(db.listToolCalls(runId)).toEqual([]);
  });
});

describe("the path a file call names", () => {
  it("returns the raw path for read, edit and write, and null for everything else", () => {
    expect(actionPath("read", { path: "src/a.ts" })).toBe("src/a.ts");
    expect(actionPath("edit", { file_path: "src/b.ts" })).toBe("src/b.ts");
    expect(actionPath("write", { path: "  " })).toBeNull();
    expect(actionPath("bash", { command: "cat src/a.ts", path: "src/a.ts" })).toBeNull();
    expect(actionPath("grep", { pattern: "x", path: "src" })).toBeNull();
  });
});
