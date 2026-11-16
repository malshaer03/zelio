import { describe, expect, it } from "vitest";

import type { AgentEvent, AgentRuntime, RunToolCall } from "../src/run/types.js";
import {
  STALL_TICKS,
  WATCHDOG_PROMPT,
  callLines,
  consultWatchdog,
  lookLabel,
  onPlan,
  readWatchdogDecision,
  runOffset,
  watchdogPacket,
  watchdogSignals,
  watchdogSummary,
  type WatchdogInput,
  type WatchdogTickState,
} from "../src/run/watchdog.js";

const WORKTREE = "/repo/.zelio/worktrees/t1";

let seq = 0;
function call(tool: string, detail: string, extra: Partial<RunToolCall> = {}): RunToolCall {
  seq += 1;
  return {
    seq,
    tool,
    detail,
    path: null,
    state: "done",
    blocked: false,
    startedAt: seq,
    endedAt: seq,
    output: null,
    ...extra,
  };
}

const fresh: WatchdogTickState = {
  lastSeq: 0,
  edited: false,
  unchangedTicks: 0,
  offPlan: new Set(),
};
const context = { likelyFiles: ["src/sync.ts", "test/"], worktreePath: WORKTREE };
const kinds = (calls: RunToolCall[], state = fresh, ctx = context) =>
  watchdogSignals(calls, state, ctx).signals.map((signal) => signal.kind);

describe("watchdogSignals", () => {
  it("is quiet on a run that reads, edits and tests once", () => {
    const calls = [
      call("read", "src/sync.ts", { path: "src/sync.ts" }),
      call("bash", "pnpm test test/sync.test.ts"),
    ];
    expect(kinds(calls, { ...fresh, edited: true })).toEqual([]);
  });

  it("raises the same command head three times as a loop", () => {
    const calls = [
      call("bash", "pnpm test test/a.test.ts"),
      call("bash", "pnpm test test/a.test.ts -t one"),
      call("bash", "pnpm test test/a.test.ts -t two"),
    ];
    const { signals } = watchdogSignals(calls, { ...fresh, edited: true }, context);
    expect(signals).toEqual([
      { kind: "repeating", text: 'ran "pnpm test test/a.test.ts" 3 times since the last look' },
    ]);
  });

  it("only counts calls made since the last look", () => {
    const calls = [
      call("bash", "pnpm check"),
      call("bash", "pnpm check"),
      call("bash", "pnpm check"),
    ];
    const answered = { ...fresh, edited: true, lastSeq: calls.at(-1)!.seq };
    expect(kinds([...calls, call("bash", "pnpm check")], answered)).toEqual([]);
  });

  it("raises a file read three times with no edit between, and resets on an edit", () => {
    const read = () => call("read", "src/sync.ts", { path: `${WORKTREE}/src/sync.ts` });
    expect(kinds([read(), read(), read()], { ...fresh, edited: true })).toEqual(["rereading"]);
    const edit = call("edit", "src/sync.ts", { path: "src/sync.ts" });
    expect(kinds([read(), read(), edit, read()], { ...fresh, edited: true })).toEqual([]);
  });

  it("raises failures and guard refusals separately", () => {
    const failed = () => call("bash", `node x${seq}.js`, { state: "failed" });
    expect(kinds([failed(), failed(), failed()], { ...fresh, edited: true })).toEqual(["failing"]);
    const blocked = () => call("bash", `rm -rf y${seq}`, { state: "failed", blocked: true });
    expect(kinds([blocked(), blocked()], { ...fresh, edited: true })).toEqual(["blocked"]);
  });

  it("raises the first edit once", () => {
    const edit = call("edit", "src/sync.ts", { path: "src/sync.ts" });
    expect(kinds([edit])).toEqual(["first_edit"]);
    expect(kinds([edit], { ...fresh, edited: true })).toEqual([]);
  });

  it("raises a stalled worktree only after the run has edited", () => {
    const quiet = { ...fresh, unchangedTicks: STALL_TICKS };
    expect(kinds([], quiet)).toEqual([]);
    expect(kinds([], { ...quiet, edited: true })).toEqual(["stalled"]);
  });

  it("raises an edit outside the likely files once per path", () => {
    const off = call("write", "src/other.ts", { path: `${WORKTREE}/src/other.ts` });
    const onTest = call("write", "test/sync.test.ts", { path: "test/sync.test.ts" });
    const state = { ...fresh, edited: true };
    const result = watchdogSignals([off, onTest], state, context);
    expect(result.offPlan).toEqual(["src/other.ts"]);
    expect(result.signals).toEqual([
      { kind: "off_plan", text: "edited files the ticket did not name: src/other.ts" },
    ]);
    expect(kinds([off], { ...state, offPlan: new Set(["src/other.ts"]) })).toEqual([]);
  });

  it("never counts a test file as off the plan", () => {
    const tests = [
      call("write", "test/sync.test.ts", { path: `${WORKTREE}/test/sync.test.ts` }),
      call("edit", "src/sync.test.ts", { path: "src/sync.test.ts" }),
    ];
    const named = { ...context, likelyFiles: ["src/sync.ts"] };
    expect(kinds(tests, { ...fresh, edited: true }, named)).toEqual([]);
  });

  it("raises no off-plan edit when the ticket names no files", () => {
    const off = call("write", "src/other.ts", { path: "src/other.ts" });
    expect(kinds([off], { ...fresh, edited: true }, { ...context, likelyFiles: [] })).toEqual([]);
  });

  it("matches a likely file exactly or as a folder", () => {
    expect(onPlan("src/sync.ts", ["./src/sync.ts"])).toBe(true);
    expect(onPlan("src/run/a.ts", ["src/run/"])).toBe(true);
    expect(onPlan("src/sync.tsx", ["src/sync.ts"])).toBe(false);
  });
});

describe("readWatchdogDecision", () => {
  const fenced = (value: unknown) => `Looked.\n\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

  it("reads each decision", () => {
    expect(readWatchdogDecision(fenced({ decision: "continue" }))).toEqual({
      decision: "continue",
    });
    expect(readWatchdogDecision(fenced({ decision: "steer", message: " Stop. " }))).toEqual({
      decision: "steer",
      message: "Stop.",
    });
    expect(readWatchdogDecision(fenced({ decision: "escalate", reason: "Wrong ticket" }))).toEqual({
      decision: "escalate",
      reason: "Wrong ticket",
    });
  });

  it("rejects an empty message, an unknown decision, and prose", () => {
    expect(readWatchdogDecision(fenced({ decision: "steer", message: "" }))).toBeNull();
    expect(readWatchdogDecision(fenced({ decision: "abort" }))).toBeNull();
    expect(readWatchdogDecision("it looks fine")).toBeNull();
  });
});

const input: WatchdogInput = {
  ticketId: "t1",
  title: "Retry the sync",
  goal: "Retry a failed sync three times",
  outOfScope: "The scheduler",
  acceptance: "A failed sync retries three times",
  likelyFiles: ["src/sync.ts"],
  verify: [{ label: "unit", command: "pnpm test test/sync.test.ts" }],
  reasons: ['ran "pnpm check" 3 times since the last look'],
  minutes: 7,
  leadGuidance: [],
  earlierSteers: ["Watchdog steer 1 of 3:\n\nStop running the full suite."],
  steersLeft: 2,
  calls: ["[done] bash pnpm check"],
  diff: "+ retry(3)",
  worktreePath: WORKTREE,
};

describe("watchdogPacket", () => {
  it("includes only the latest captured failure output, bounded to its tail", () => {
    const calls = [
      call("bash", "old check", { state: "failed", output: "old failure" }),
      call("bash", "new check", { state: "failed", output: `${"x".repeat(3_100)}\nexpected card` }),
      call("read", "test/route.test.ts"),
    ];
    const lines = callLines(calls).join("\n");
    expect(lines).toContain("expected card");
    expect(lines).toContain("Captured failure output (tail):");
    expect(lines).not.toContain("old failure");
    expect(lines).not.toContain("x".repeat(3_100));
  });

  it("carries the ticket, the reason, earlier steers and the diff", () => {
    const packet = watchdogPacket(input);
    expect(packet).toContain("Ticket t1: Retry the sync");
    expect(packet).toContain("The run has been going for 7 minutes.");
    expect(packet).toContain(
      'Why you are looking:\n- ran "pnpm check" 3 times since the last look',
    );
    expect(packet).toContain("Steers left on this run: 2.");
    expect(packet).toContain("The lead's guidance on this ticket:\n(none)");
    expect(packet).toContain(
      "What you already told the developer:\n1. Watchdog steer 1 of 3:\n\nStop running the full suite.",
    );
    expect(packet).toContain("Recent tool calls, newest last:\n1. [done] bash pnpm check");
    expect(packet).toContain("```diff\n+ retry(3)\n```");
  });

  it("tells the watchdog that leaving a run alone is the usual answer", () => {
    expect(WATCHDOG_PROMPT).toContain("This is the usual answer.");
  });
});

describe("consultWatchdog", () => {
  it("spawns a read-only look and parses its answer", async () => {
    const spawned: { readOnly?: boolean; systemPrompt?: string }[] = [];
    const runtime: AgentRuntime = {
      spawn(_cwd, _prompt, options = {}) {
        spawned.push(options);
        return {
          aborted: false,
          abort() {},
          events: (async function* (): AsyncGenerator<AgentEvent> {
            yield {
              type: "text",
              text: '```json\n{"decision":"steer","message":"Edit sync.ts."}\n```',
            };
            yield { type: "exit", code: 0, stderr: "", timedOut: false };
          })(),
        };
      },
    };
    await expect(consultWatchdog(input, { runtime })).resolves.toEqual({
      decision: "steer",
      message: "Edit sync.ts.",
    });
    expect(spawned[0]).toMatchObject({ readOnly: true, systemPrompt: WATCHDOG_PROMPT });
  });
});

describe("what a look leaves behind", () => {
  it("labels the trace row while it looks and once it answers", () => {
    const look = {
      at: 70_000,
      reasons: ["the run made its first edit"],
      answer: "pending" as const,
    };
    expect(lookLabel(look)).toBe("Watchdog looking: the run made its first edit");
    expect(lookLabel({ ...look, answer: "continue" })).toBe(
      "Watchdog: on track (the run made its first edit)",
    );
  });

  it("summarises every look with its offset, answer and reasons", () => {
    expect(runOffset(9_400)).toBe("9s");
    expect(runOffset(190_000)).toBe("3m10s");
    expect(
      watchdogSummary([
        { at: 70_000, reasons: ["read a.ts three times without changing it"], answer: "continue" },
        { at: 190_000, reasons: ["routine look", "edited b.ts"], answer: "steer" },
        { at: 260_000, reasons: ["the worktree has not changed"], answer: "pending" },
      ]),
    ).toBe(
      [
        "Watchdog looked 3 times during this run:",
        "- 1m10s in: on track. Why it looked: read a.ts three times without changing it",
        "- 3m10s in: steered. Why it looked: routine look; edited b.ts",
        "- 4m20s in: still looking when the run ended. Why it looked: the worktree has not changed",
      ].join("\n"),
    );
    expect(watchdogSummary([{ at: 0, reasons: ["x"], answer: "none" }])).toMatch(
      /^Watchdog looked once during this run:/,
    );
  });
});
