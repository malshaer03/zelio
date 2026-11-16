import { describe, expect, it } from "vitest";

import {
  LEAD_PROMPT,
  LEAD_TOOLS,
  consultLead,
  leadPacket,
  readLeadDecision,
  type LeadInput,
} from "../src/run/lead.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";

const fenced = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";

const input: LeadInput = {
  ticketId: "T-42",
  title: "Add retry to the sync job",
  goal: "Retry transient failures.",
  outOfScope: "Changing the scheduler.",
  acceptance: "Retries three times.",
  likelyFiles: ["src/sync.ts"],
  context: ["src/sync.ts:12 — run() already catches and logs", "User intent: stop nightly gaps"],
  verify: [{ label: "unit", command: "pnpm test test/sync.test.ts" }],
  trigger: "checks_failing",
  reason: "unit failed with exit 1",
  failure: "AssertionError: expected 3 retries",
  diff: "+ retry(3)",
  actions: ["[FAILED] pnpm test test/sync.test.ts", "[ok] pnpm lint"],
  consult: 1,
  earlier: [],
  worktreePath: "/tmp/worktree-42",
};

describe("readLeadDecision", () => {
  it("reads a valid guide", () => {
    expect(readLeadDecision(fenced({ decision: "guide", guidance: " Fix retry count. " }))).toEqual(
      { decision: "guide", guidance: "Fix retry count." },
    );
  });

  it("reads a revise with verify and acceptance", () => {
    expect(
      readLeadDecision(
        fenced({
          decision: "revise",
          guidance: "The check names a missing file.",
          verify: [{ label: "unit", command: "pnpm test test/new.test.ts" }],
          acceptance: "Retries three times.",
        }),
      ),
    ).toEqual({
      decision: "revise",
      guidance: "The check names a missing file.",
      verify: [{ label: "unit", command: "pnpm test test/new.test.ts" }],
      acceptance: "Retries three times.",
    });
  });

  it("reads a revise with only verify", () => {
    expect(
      readLeadDecision(
        fenced({
          decision: "revise",
          guidance: "Use the real script.",
          verify: [{ label: "unit", command: "pnpm test" }],
        }),
      ),
    ).toEqual({
      decision: "revise",
      guidance: "Use the real script.",
      verify: [{ label: "unit", command: "pnpm test" }],
    });
  });

  it("reads a revise with only acceptance", () => {
    expect(
      readLeadDecision(
        fenced({
          decision: "revise",
          guidance: "Acceptance contradicts the repo.",
          acceptance: "Retries once.",
        }),
      ),
    ).toEqual({
      decision: "revise",
      guidance: "Acceptance contradicts the repo.",
      acceptance: "Retries once.",
    });
  });

  it("rejects a revise with neither verify nor acceptance", () => {
    expect(
      readLeadDecision(fenced({ decision: "revise", guidance: "Changed my mind." })),
    ).toBeNull();
  });

  it("reads a valid ask and rejects 1 or 5 options", () => {
    expect(
      readLeadDecision(
        fenced({ decision: "ask", question: "Which provider?", options: ["A", "B"] }),
      ),
    ).toEqual({ decision: "ask", question: "Which provider?", options: ["A", "B"] });
    expect(
      readLeadDecision(fenced({ decision: "ask", question: "Which?", options: ["A"] })),
    ).toBeNull();
    expect(
      readLeadDecision(
        fenced({ decision: "ask", question: "Which?", options: ["A", "B", "C", "D", "E"] }),
      ),
    ).toBeNull();
  });

  it("rejects an unknown decision and overlong guidance", () => {
    expect(readLeadDecision(fenced({ decision: "merge", guidance: "x" }))).toBeNull();
    expect(readLeadDecision(fenced({ decision: "guide", guidance: "x".repeat(2001) }))).toBeNull();
  });

  it("picks the last fenced block when there are two", () => {
    const text = `${fenced({ decision: "ask", question: "old?", options: ["A", "B"] })}\n\nFinal:\n${fenced({ decision: "guide", guidance: "use the new plan" })}`;
    expect(readLeadDecision(text)).toEqual({ decision: "guide", guidance: "use the new plan" });
  });

  it("reads bare JSON without fences", () => {
    expect(readLeadDecision('{"decision":"guide","guidance":"Edit retry.ts"}')).toEqual({
      decision: "guide",
      guidance: "Edit retry.ts",
    });
  });

  it("returns null for prose only", () => {
    expect(readLeadDecision("The developer should probably retry more.")).toBeNull();
  });
});

describe("leadPacket", () => {
  it("contains the ticket, trigger, verify, failure, actions and diff", () => {
    const packet = leadPacket(input);
    expect(packet).toContain("Ticket T-42: Add retry to the sync job");
    expect(packet).toContain("the board's checks still fail");
    expect(packet).toContain("- unit: pnpm test test/sync.test.ts");
    expect(packet).toContain("AssertionError: expected 3 retries");
    expect(packet).toContain("1. [FAILED] pnpm test test/sync.test.ts");
    expect(packet).toContain("```diff\n+ retry(3)\n```");
  });

  it("names the other triggers in words", () => {
    expect(leadPacket({ ...input, trigger: "developer_blocked" })).toContain(
      "the developer reported a blocker",
    );
    expect(leadPacket({ ...input, trigger: "no_status" })).toContain(
      "the developer stopped without finishing",
    );
  });

  it("says no changes for an empty diff", () => {
    expect(leadPacket({ ...input, diff: "" })).toContain("(no changes)");
  });

  it("carries the planner's likely files and verified facts", () => {
    const packet = leadPacket(input);
    expect(packet).toContain("Likely files:\n- src/sync.ts");
    expect(packet).toContain(
      "What the planner verified:\n- src/sync.ts:12 — run() already catches and logs\n- User intent: stop nightly gaps",
    );
    const bare = leadPacket({ ...input, likelyFiles: [], context: [] });
    expect(bare).toContain("Likely files:\n(none)");
    expect(bare).toContain("What the planner verified:\n(none)");
  });

  it("leaves out earlier answers on a first consult and lists them on a later one", () => {
    expect(leadPacket(input)).not.toContain("Your earlier answers");
    const second = leadPacket({
      ...input,
      consult: 2,
      earlier: ["Lead guidance:\n\nRetry inside run()", "x".repeat(5000)],
    });
    expect(second).toContain(
      "Your earlier answers on this ticket (the developer followed them and is stuck again):\n1.\nLead guidance:\n\nRetry inside run()\n2.",
    );
    expect(second).toContain(`${"x".repeat(3000)}…`);
    expect(second).not.toContain("x".repeat(3001));
  });

  it("tells the lead not to repeat itself", () => {
    expect(LEAD_PROMPT).toContain("do not repeat them");
  });
});

interface Spawned {
  cwd: string;
  prompt: string;
  options: AgentSpawnOptions | undefined;
}

function fakeRuntime(mode: "answer" | "hang" | "throw", text = "") {
  const spawns: Spawned[] = [];
  let aborts = 0;
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, options) {
      spawns.push({ cwd, prompt, options });
      if (mode === "throw") throw new Error("spawn failed");
      let aborted = false;
      return {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          aborts += 1;
        },
        events: (async function* (): AsyncGenerator<AgentEvent> {
          if (mode === "hang") {
            await new Promise<void>(() => {});
            return;
          }
          yield { type: "text", text };
          yield { type: "exit", code: 0, stderr: "", timedOut: false };
        })(),
      };
    },
  };
  return { runtime, spawns, aborts: () => aborts };
}

describe("consultLead", () => {
  it("returns the parsed decision and spawns a read-only lead", async () => {
    const fake = fakeRuntime("answer", fenced({ decision: "guide", guidance: "Edit retry.ts." }));
    const result = await consultLead(input, { runtime: fake.runtime });

    expect(result).toEqual({ decision: "guide", guidance: "Edit retry.ts." });
    expect(fake.spawns).toHaveLength(1);
    const [spawn] = fake.spawns;
    expect(spawn!.cwd).toBe(input.worktreePath);
    expect(spawn!.options?.readOnly).toBe(true);
    expect(spawn!.options?.tools).toEqual(LEAD_TOOLS);
    expect(spawn!.options?.systemPrompt).toBe(LEAD_PROMPT);
    expect(spawn!.options?.command).toBeUndefined();
    expect(spawn!.options?.model).toBeUndefined();
  });

  it("captures a bounded unparseable answer for the blocker", async () => {
    const fake = fakeRuntime("answer", `${"x".repeat(4000)}tail`);
    let attempt = "";
    const result = await consultLead(
      {
        ...input,
        onAttempt: (text) => {
          attempt = text;
        },
      },
      { runtime: fake.runtime },
    );
    expect(result).toBeNull();
    expect(attempt).toHaveLength(3000);
    expect(attempt.endsWith("tail")).toBe(true);
  });

  it("captures investigation tools and partial output when the lead times out", async () => {
    let aborted = false;
    let attempt = "";
    const runtime: AgentRuntime = {
      spawn() {
        return {
          get aborted() {
            return aborted;
          },
          abort() {
            aborted = true;
          },
          events: (async function* (): AsyncGenerator<AgentEvent> {
            yield { type: "tool_start", tool: "read", args: {}, label: "test/fixture.ts" };
            yield { type: "text", text: "Looking at the fixture" };
            await new Promise<void>(() => {});
          })(),
        };
      },
    };
    expect(
      await consultLead(
        {
          ...input,
          onAttempt: (text) => {
            attempt = text;
          },
        },
        { runtime, timeoutMs: 50 },
      ),
    ).toBeNull();
    expect(aborted).toBe(true);
    expect(attempt).toContain("read: test/fixture.ts");
    expect(attempt).toContain("Looking at the fixture");
  });

  it("aborts and returns null when the run never exits", async () => {
    const fake = fakeRuntime("hang");
    const result = await consultLead(input, { runtime: fake.runtime, timeoutMs: 50 });

    expect(result).toBeNull();
    expect(fake.aborts()).toBe(1);
  });

  it("returns null when spawn throws", async () => {
    const fake = fakeRuntime("throw");
    await expect(consultLead(input, { runtime: fake.runtime })).resolves.toBeNull();
  });
});
