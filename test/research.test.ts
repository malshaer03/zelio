import { describe, expect, it } from "vitest";

import { SCOUT_PROMPT, SCOUT_TOOL_BUDGET } from "../src/orchestrator/explore.js";
import {
  MAX_RESEARCH,
  RESEARCH_TOOLS,
  SCOUT_STEER_MESSAGE,
  normaliseResearch,
  researchPrompt,
  runResearch,
} from "../src/orchestrator/research.js";
import type { ResearchFinding, ResearchQuestion } from "../src/orchestrator/types.js";
import type { AgentEvent, AgentRun, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";

const q = (question: string, paths: string[] = []): ResearchQuestion => ({ question, paths });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** An indexed item, failing loudly when the test expected one. */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

interface Plan {
  chunks?: string[];
  delayMs?: number;
  hang?: boolean;
  spawnError?: string;
  streamError?: string;
  /** `tool_start` events to emit, before any text, each counted toward the scout's budget. */
  toolStarts?: number;
  /** The adapter has no `sendMessage`, the way some harnesses never will. */
  noSendMessage?: boolean;
}

interface Call {
  cwd: string;
  prompt: string;
  options: AgentSpawnOptions | undefined;
  aborts: number;
  sendMessages: string[];
}

/** A runtime whose behaviour is picked per prompt; every spawn is recorded. */
function fakeRuntime(plan: (prompt: string) => Plan) {
  const calls: Call[] = [];
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, options) {
      const call: Call = { cwd, prompt, options, aborts: 0, sendMessages: [] };
      calls.push(call);
      const script = plan(prompt);
      if (script.spawnError) throw new Error(script.spawnError);

      let aborted = false;
      let wake: () => void = () => {};
      const stopped = new Promise<void>((resolve) => {
        wake = resolve;
      });

      const events = async function* (): AsyncGenerator<AgentEvent> {
        for (let i = 0; i < (script.toolStarts ?? 0); i += 1) {
          yield { type: "tool_start", tool: "read", args: {}, label: "Reading" };
        }
        for (const text of script.chunks ?? []) yield { type: "text", text };
        if (script.hang) await stopped;
        else if (script.delayMs) await Promise.race([sleep(script.delayMs), stopped]);
        if (script.streamError) throw new Error(script.streamError);
        yield { type: "exit", code: 0, stderr: "", timedOut: false };
      };

      const run: AgentRun = {
        events: events(),
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          call.aborts += 1;
          wake();
        },
        ...(script.noSendMessage
          ? {}
          : {
              async sendMessage(text: string) {
                call.sendMessages.push(text);
                return true;
              },
            }),
      };
      return run;
    },
  };
  return { runtime, calls };
}

describe("normaliseResearch", () => {
  it("trims questions and paths and drops empty paths", () => {
    expect(
      normaliseResearch([
        { question: "  where is status?  ", paths: [" src/db ", "", 7, "src/x"] },
      ]),
    ).toEqual([{ question: "where is status?", paths: ["src/db", "src/x"] }]);
  });

  it("drops invalid questions and keeps the valid ones in order", () => {
    expect(
      normaliseResearch([
        { question: "   " },
        { question: "x".repeat(20_001) },
        null,
        "text",
        { question: 4 },
        { question: "ok" },
      ]),
    ).toEqual([{ question: "ok", paths: [] }]);
  });

  it("caps questions at MAX_RESEARCH and paths at six", () => {
    const many = Array.from({ length: 5 }, (_, index) => ({ question: `q${index}` }));
    const result = normaliseResearch(many);
    expect(result.map((item) => item.question)).toEqual(["q0", "q1", "q2"]);
    expect(result).toHaveLength(MAX_RESEARCH);

    const wide = { question: "wide", paths: Array.from({ length: 9 }, (_, i) => `p${i}`) };
    expect(at(normaliseResearch([wide]), 0).paths).toHaveLength(6);
  });

  it("keeps a question of exactly 300 characters", () => {
    expect(at(normaliseResearch([{ question: "x".repeat(300) }]), 0).question).toHaveLength(300);
  });

  it("returns nothing for a non-array", () => {
    expect(normaliseResearch({ question: "x" })).toEqual([]);
    expect(normaliseResearch(undefined)).toEqual([]);
    expect(normaliseResearch("x")).toEqual([]);
  });
});

describe("researchPrompt", () => {
  it("lists the question and its starting paths, then the closing line", () => {
    const prompt = researchPrompt(q("where is status written?", ["src/db"]));
    expect(prompt).toContain("Question:\nwhere is status written?");
    expect(prompt).toContain("Start here:\n- src/db");
    expect(
      prompt.endsWith("Answer with findings and cited paths. No card, no code, no plan."),
    ).toBe(true);
  });

  it("omits the starting list when there are no paths", () => {
    expect(researchPrompt(q("anything"))).not.toContain("Start here:");
  });
});

describe("runResearch", () => {
  it("runs three questions concurrently and keeps the input order", async () => {
    const delays: Record<string, number> = {
      "alpha check": 120,
      "beta check": 60,
      "gamma check": 10,
    };
    const { runtime } = fakeRuntime((prompt) => {
      const key = Object.keys(delays).find((name) => prompt.includes(name)) ?? "alpha check";
      return { chunks: [`answer for ${key}`], delayMs: delays[key] };
    });

    const finished: string[] = [];
    const started = Date.now();
    const findings = await runResearch([q("alpha check"), q("beta check"), q("gamma check")], {
      runtime,
      cwd: "/repo",
      onFinding: (finding) => finished.push(finding.question),
    });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(300);
    expect(findings.map((finding) => finding.question)).toEqual([
      "alpha check",
      "beta check",
      "gamma check",
    ]);
    expect(findings.map((finding) => finding.answer)).toEqual([
      "answer for alpha check",
      "answer for beta check",
      "answer for gamma check",
    ]);
    expect(finished).toEqual(["gamma check", "beta check", "alpha check"]);
    expect(findings.every((finding) => finding.error === null)).toBe(true);
  });

  it("spawns each scout read-only with the scout tools, prompt and low thinking", async () => {
    const { runtime, calls } = fakeRuntime(() => ({ chunks: ["ok"] }));
    await runResearch([q("alpha check", ["src/a"])], {
      runtime,
      cwd: "/repo",
      command: "pi-scout",
      model: "cheap-model",
    });

    expect(calls).toHaveLength(1);
    expect(at(calls, 0).cwd).toBe("/repo");
    expect(at(calls, 0).prompt).toContain("Start here:\n- src/a");
    expect(at(calls, 0).options).toMatchObject({
      readOnly: true,
      tools: RESEARCH_TOOLS,
      systemPrompt: SCOUT_PROMPT,
      thinking: "low",
      command: "pi-scout",
      model: "cheap-model",
    });
  });

  it("leaves out command and model when they are empty", async () => {
    const { runtime, calls } = fakeRuntime(() => ({ chunks: ["ok"] }));
    await runResearch([q("alpha check")], { runtime, cwd: "/repo", command: "  ", model: "" });
    expect(at(calls, 0).options).not.toHaveProperty("command");
    expect(at(calls, 0).options).not.toHaveProperty("model");
  });

  it("steers a scout once it crosses the tool budget, instead of waiting for the timeout", async () => {
    const { runtime, calls } = fakeRuntime(() => ({
      toolStarts: SCOUT_TOOL_BUDGET,
      chunks: ["Answer after the nudge."],
    }));

    const findings = await runResearch([q("alpha check")], { runtime, cwd: "/repo" });

    expect(at(calls, 0).sendMessages).toEqual([SCOUT_STEER_MESSAGE]);
    expect(at(findings, 0)).toMatchObject({ answer: "Answer after the nudge.", error: null });
  });

  it("does not steer a scout that stays under the tool budget", async () => {
    const { runtime, calls } = fakeRuntime(() => ({
      toolStarts: SCOUT_TOOL_BUDGET - 1,
      chunks: ["ok"],
    }));

    await runResearch([q("alpha check")], { runtime, cwd: "/repo" });

    expect(at(calls, 0).sendMessages).toEqual([]);
  });

  it("still answers past the tool budget when the adapter cannot be steered", async () => {
    const { runtime } = fakeRuntime(() => ({
      toolStarts: SCOUT_TOOL_BUDGET,
      chunks: ["ok"],
      noSendMessage: true,
    }));

    const findings = await runResearch([q("alpha check")], { runtime, cwd: "/repo" });

    expect(at(findings, 0)).toMatchObject({ answer: "ok", error: null });
  });

  it("keeps partial text from a scout that times out", async () => {
    const { runtime, calls } = fakeRuntime((prompt) =>
      prompt.includes("partial check")
        ? { chunks: ["Half a finding.", " More."], hang: true }
        : { hang: true },
    );

    const findings = await runResearch([q("partial check"), q("silent check")], {
      runtime,
      cwd: "/repo",
      timeoutMs: 30,
    });

    expect(at(findings, 0).answer).toBe("Half a finding. More.");
    expect(at(findings, 0).error).toMatch(/^timed out after .*s; answer is partial$/);
    expect(at(findings, 1).answer).toBe("");
    expect(at(findings, 1).error).toMatch(/^timed out after .*s$/);
    expect(calls.map((call) => call.aborts)).toEqual([1, 1]);
  });

  it("turns a spawn failure into an error finding while the others succeed", async () => {
    const { runtime } = fakeRuntime((prompt) =>
      prompt.includes("boom") ? { spawnError: "no such harness" } : { chunks: ["ok"] },
    );

    const findings = await runResearch([q("boom check"), q("fine check")], {
      runtime,
      cwd: "/repo",
    });

    expect(at(findings, 0)).toMatchObject({ answer: "", error: "no such harness" });
    expect(at(findings, 1)).toMatchObject({ answer: "ok", error: null });
  });

  it("reports a stream that throws with its message and no answer", async () => {
    const { runtime } = fakeRuntime(() => ({ chunks: ["half"], streamError: "socket hung up" }));
    const finding = at(await runResearch([q("alpha check")], { runtime, cwd: "/repo" }), 0);
    expect(finding).toMatchObject({ answer: "", error: "socket hung up" });
  });

  it("reports a scout that exits with nothing written", async () => {
    const { runtime } = fakeRuntime(() => ({ chunks: ["   "] }));
    const finding = at(await runResearch([q("alpha check")], { runtime, cwd: "/repo" }), 0);
    expect(finding).toMatchObject({ answer: "", error: "the scout returned nothing" });
  });

  it("cancels every running scout when the signal aborts", async () => {
    const controller = new AbortController();
    const { runtime, calls } = fakeRuntime(() => ({ hang: true }));

    const pending = runResearch([q("one check"), q("two check")], {
      runtime,
      cwd: "/repo",
      signal: controller.signal,
      timeoutMs: 5_000,
    });
    controller.abort();
    const findings = await pending;

    expect(findings.map((finding) => finding.error)).toEqual(["cancelled", "cancelled"]);
    expect(calls.map((call) => call.aborts)).toEqual([1, 1]);
  });

  it("does not spawn anything when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { runtime, calls } = fakeRuntime(() => ({ chunks: ["ok"] }));

    const findings = await runResearch([q("one check")], {
      runtime,
      cwd: "/repo",
      signal: controller.signal,
    });

    expect(at(findings, 0)).toMatchObject({ answer: "", error: "cancelled" });
    expect(calls).toHaveLength(0);
  });

  it("calls onFinding once per question with an increasing done count", async () => {
    const { runtime } = fakeRuntime((prompt) =>
      prompt.includes("alpha") ? { chunks: ["a"], delayMs: 40 } : { chunks: ["b"], delayMs: 5 },
    );

    const seen: Array<{ question: string; done: number; total: number }> = [];
    await runResearch([q("alpha check"), q("beta check")], {
      runtime,
      cwd: "/repo",
      onFinding: (finding: ResearchFinding, done, total) =>
        seen.push({ question: finding.question, done, total }),
    });

    expect(seen.map((item) => item.done)).toEqual([1, 2]);
    expect(seen.every((item) => item.total === 2)).toBe(true);
    expect(seen.map((item) => item.question).sort()).toEqual(["alpha check", "beta check"]);
  });

  it("returns nothing and spawns nothing for empty input", async () => {
    const { runtime, calls } = fakeRuntime(() => ({ chunks: ["ok"] }));
    await expect(runResearch([], { runtime, cwd: "/repo" })).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });
});
