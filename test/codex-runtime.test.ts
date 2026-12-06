import { join } from "node:path";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { listCodexModels } from "../src/run/codex-client.js";
import {
  CODEX_INSTRUCTION_FILES,
  CODEX_READING_RULE,
  CodexRuntime,
  codexInstructions,
  runUsage,
} from "../src/run/codex-runtime.js";
import { HarnessRuntime } from "../src/run/harness-runtime.js";
import {
  CODING_AGENT_PROMPT,
  TOOL_READING_RULE,
  VERIFIED_CODING_AGENT_PROMPT,
} from "../src/run/prompt.js";
import type { AgentEvent, AgentRun } from "../src/run/types.js";

const fixture = join(process.cwd(), "test/fixtures/fake-codex-app-server.mjs");

function runtime(): CodexRuntime {
  return new CodexRuntime({ command: fixture, timeoutMs: 5_000 });
}

async function collect(run: AgentRun): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of run.events) events.push(event);
  return events;
}

describe("Codex ticket runtime", () => {
  it("maps a completed turn to the board's events", async () => {
    const events = await collect(runtime().spawn(process.cwd(), "do it"));

    expect(events).toContainEqual({ type: "session", id: "thr_test" });
    expect(events).toContainEqual({ type: "text", text: "working" });
    expect(events).toContainEqual({
      type: "tool_start",
      tool: "bash",
      args: { command: "ls 1" },
      label: "Running ls 1",
      callId: "item-1",
    });
    // Cached and cache-write tokens are parts of inputTokens, not extra to it.
    expect(events).toContainEqual({ type: "usage", input: 10, output: 3, cost: null });
    expect(events).toContainEqual({ type: "settled" });
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });
  });

  it("isolates a read-only scout while keeping its repo-reading turn available", async () => {
    const capture = join(tmpdir(), `zelio-codex-scout-${randomUUID()}.jsonl`);
    try {
      await collect(
        runtime().spawn(process.cwd(), "read the repository", {
          readOnly: true,
          tools: ["read", "grep", "find", "ls"],
          env: { CODEX_FIXTURE_CAPTURE: capture },
        }),
      );
      const messages = readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> });
      const thread = messages.find((message) => message.method === "thread/start");

      expect(messages.find((message) => message.method === "config/read")?.params).toEqual({
        cwd: process.cwd(),
        includeLayers: false,
      });
      expect(thread?.params.config).toMatchObject({
        web_search: "disabled",
        features: { apps: false, hooks: false, multi_agent: false },
        mcp_servers: { personal: { enabled: false }, workspace: { enabled: false } },
        plugins: {
          _default: { enabled: false },
          personal: { enabled: false },
          managed: { enabled: false },
        },
      });
    } finally {
      // This fixture is the test's output, not repository state.
      rmSync(capture, { force: true });
    }
  });

  it("keeps automatic project instructions on other read-only Codex agents", async () => {
    const capture = join(tmpdir(), `zelio-codex-readonly-${randomUUID()}.jsonl`);
    try {
      await collect(
        runtime().spawn(process.cwd(), "review the repository", {
          readOnly: true,
          env: { CODEX_FIXTURE_CAPTURE: capture },
        }),
      );
      const messages = readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> });
      const thread = messages.find((message) => message.method === "thread/start");

      expect(messages.some((message) => message.method === "config/read")).toBe(false);
      expect(thread?.params.config).toBeUndefined();
    } finally {
      rmSync(capture, { force: true });
    }
  });

  it("does not count a completed command without an exit code as a pass", async () => {
    const events = await collect(
      runtime().spawn(process.cwd(), "verify", {
        env: { CODEX_FIXTURE_EXIT_CODE: "missing" },
      }),
    );
    expect(events).toContainEqual({
      type: "tool_end",
      tool: "bash",
      isError: true,
      callId: "item-1",
    });
  });

  it("keeps an asynchronous command open until its final polled result", async () => {
    const events = await collect(
      runtime().spawn(process.cwd(), "verify", {
        env: { CODEX_FIXTURE_ASYNC_COMMAND: "1", CODEX_FIXTURE_EXIT_CODE: "0" },
      }),
    );
    expect(events.filter((event) => event.type === "tool_start")).toHaveLength(1);
    expect(events.filter((event) => event.type === "tool_end")).toEqual([
      { type: "tool_end", tool: "bash", isError: false, callId: "item-1" },
    ]);
  });

  it.each([
    ["/bin/zsh -lc 'pnpm check'", "pnpm check", ".", "pnpm check"],
    [
      "/bin/bash -c \"grep -qx 'ready' state.txt\"",
      "grep -qx 'ready' state.txt",
      ".",
      "grep -qx 'ready' state.txt",
    ],
    ["/bin/zsh -lc 'pnpm check || true'", "pnpm check", ".", "/bin/zsh -lc 'pnpm check || true'"],
    ["/bin/zsh -lc 'pnpm check'", "pnpm check", "/elsewhere", "/bin/zsh -lc 'pnpm check'"],
  ])(
    "records the whole observed command as evidence (%s in %s, %s)",
    async (command, action, directory, expected) => {
      const cwd = process.cwd();
      const item = {
        command,
        cwd: directory === "." ? cwd : directory,
        commandActions: [{ type: "unknown", command: action }],
      };
      const events = await collect(
        runtime().spawn(cwd, "verify", {
          env: { CODEX_FIXTURE_COMMAND_ITEM: JSON.stringify(item) },
        }),
      );
      expect(events.find((event) => event.type === "tool_start")).toMatchObject({
        args: { command: expected },
      });
    },
  );

  it("ignores activity and completion from other threads and turns", async () => {
    const events = await collect(
      runtime().spawn(process.cwd(), "do it", { env: { CODEX_FIXTURE_MODE: "nested" } }),
    );
    expect(events.filter((event) => event.type === "text")).toEqual([
      { type: "text", text: "working" },
    ]);
    expect(events.filter((event) => event.type === "usage")).toEqual([
      { type: "usage", input: 10, output: 3, cost: null },
    ]);
  });

  it("finishes on turn/completed even if the server stays alive", async () => {
    const events = await collect(
      runtime().spawn(process.cwd(), "do it", { env: { CODEX_FIXTURE_HANG_ON_CLOSE: "1" } }),
    );
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });
  });

  it.each([
    ["premature-exit", "Codex app-server exited before the turn completed"],
    ["interrupted", "Codex turn was interrupted"],
  ])("fails an unfinished turn (%s)", async (mode, stderr) => {
    const events = await collect(
      runtime().spawn(process.cwd(), "do it", { env: { CODEX_FIXTURE_MODE: mode } }),
    );
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 1, stderr });
    expect(events).not.toContainEqual({ type: "settled" });
  });

  it("keeps working through active turns and times out only after silence from this turn", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const run = new CodexRuntime({ command: fixture, timeoutMs: 1_000 }).spawn(
      process.cwd(),
      "do it",
      {
        env: { CODEX_FIXTURE_MODE: "clock" },
      },
    );
    try {
      const events: AgentEvent[] = [];
      for await (const event of run.events) {
        events.push(event);
        if (event.type !== "text" || event.text !== "ready") continue;
        for (const method of [
          "error",
          "item/reasoning/summaryTextDelta",
          "item/commandExecution/outputDelta",
          "unrelated",
        ]) {
          await vi.advanceTimersByTimeAsync(900);
          expect(await run.sendMessage?.(method)).toBe(true);
        }
        await vi.advanceTimersByTimeAsync(101);
        expect(run.aborted).toBe(true);
      }
      expect(events.at(-1)).toMatchObject({
        type: "exit",
        timedOut: true,
        stderr: "Codex turn timed out after inactivity",
      });
    } finally {
      run.abort();
      vi.useRealTimers();
    }
  });

  it("suspends the inactivity budget during board checks and starts a new turn afterward", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let calls = 0;
    const run = runtime().spawn(process.cwd(), "do it", {
      continuationPrompt: async () => {
        if (++calls > 1) return undefined;
        await vi.advanceTimersByTimeAsync(60_000);
        return "continue";
      },
    });
    try {
      const events = await collect(run);
      expect(calls).toBe(2);
      expect(events.filter((event) => event.type === "settled")).toHaveLength(2);
      expect(events.at(-1)).toMatchObject({ type: "exit", code: 0, timedOut: false });
    } finally {
      run.abort();
      vi.useRealTimers();
    }
  });

  it("surfaces a rejected follow-up turn", async () => {
    const events = await collect(
      new CodexRuntime({ command: fixture, timeoutMs: 1_000 }).spawn(process.cwd(), "do it", {
        env: { CODEX_FIXTURE_MODE: "reject-second" },
        continuationPrompt: async () => "continue",
      }),
    );
    expect(events.at(-1)).toMatchObject({
      type: "exit",
      code: 1,
      stderr: expect.stringContaining("second turn rejected"),
    });
  });

  it.each([undefined, "thr_existing"])(
    "keeps Codex base instructions when starting or resuming a thread (%s)",
    async (sessionId) => {
      const capture = join(tmpdir(), `zelio-codex-${randomUUID()}.jsonl`);
      try {
        await collect(
          runtime().spawn(process.cwd(), "do it", {
            sessionId,
            systemPrompt: "CUSTOM BOARD RULES",
            env: { CODEX_FIXTURE_CAPTURE: capture },
          }),
        );
        const messages = readFileSync(capture, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> });
        const thread = messages.find((message) =>
          ["thread/start", "thread/resume"].includes(message.method),
        );
        expect(thread?.method).toBe(sessionId ? "thread/resume" : "thread/start");
        expect(thread?.params.baseInstructions).toBeUndefined();
        expect(thread?.params.developerInstructions).toContain("CUSTOM BOARD RULES");
        expect(thread?.params.developerInstructions).toContain(
          "This session has a shell and apply_patch",
        );
        // A prompt without the Pi reading rule still learns how Codex reads.
        expect(thread?.params.developerInstructions).toContain(CODEX_READING_RULE);
      } finally {
        rmSync(capture, { force: true });
      }
    },
  );

  it("tells a developer run to read with sed and rg, never to avoid them", async () => {
    const capture = join(tmpdir(), `zelio-codex-${randomUUID()}.jsonl`);
    try {
      // The board's default developer prompt, the way a ticket run spawns.
      await collect(
        runtime().spawn(process.cwd(), "do it", { env: { CODEX_FIXTURE_CAPTURE: capture } }),
      );
      const thread = readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> })
        .find((message) => message.method === "thread/start");
      const sent = String(thread?.params.developerInstructions);

      expect(CODING_AGENT_PROMPT).toContain(TOOL_READING_RULE);
      expect(sent).not.toContain(TOOL_READING_RULE);
      expect(sent).not.toMatch(/not cat, sed, or shell-based grep/);
      expect(sent).toContain("sed -n 'START,ENDp'");
      expect(sent).toContain("rg -n");
      expect(sent).toContain("Never read files through python");
      // Said once, where the Pi rule stood.
      expect(sent.split(CODEX_READING_RULE)).toHaveLength(2);
    } finally {
      rmSync(capture, { force: true });
    }
  });

  it("swaps the reading rule in every prompt that carries it", () => {
    for (const prompt of [CODING_AGENT_PROMPT, VERIFIED_CODING_AGENT_PROMPT]) {
      expect(prompt).toContain(TOOL_READING_RULE);
      const sent = codexInstructions(prompt);
      expect(sent).not.toContain(TOOL_READING_RULE);
      expect(sent).toContain(CODEX_READING_RULE);
    }
  });

  it("counts this run's tokens from the thread total, not only the last request", () => {
    const ledger = { base: null, summed: { input: 0, output: 0 } };
    // A resumed thread: earlier runs already spent 1,000 in and 50 out.
    expect(
      runUsage(
        ledger,
        { inputTokens: 1_200, cachedInputTokens: 900, outputTokens: 60 },
        { inputTokens: 200, cachedInputTokens: 150, outputTokens: 10 },
      ),
    ).toEqual({ input: 200, output: 10 });
    expect(
      runUsage(
        ledger,
        { inputTokens: 1_500, cachedInputTokens: 1_100, outputTokens: 75 },
        { inputTokens: 300, cachedInputTokens: 200, outputTokens: 15 },
      ),
    ).toEqual({ input: 500, output: 25 });

    // No total from this Codex: each update is one request, summed.
    const bare = { base: null, summed: { input: 0, output: 0 } };
    runUsage(bare, undefined, { inputTokens: 100, outputTokens: 4 });
    expect(runUsage(bare, undefined, { inputTokens: 150, outputTokens: 6 })).toEqual({
      input: 250,
      output: 10,
    });
    expect(runUsage(bare, undefined, undefined)).toBeNull();
  });

  it("tells the board that Codex loads AGENTS.md itself, and only Codex", () => {
    expect(new CodexRuntime().instructionFilesFromHarness()).toEqual(CODEX_INSTRUCTION_FILES);
    const harness = new HarnessRuntime();
    expect(harness.instructionFilesFromHarness("/usr/local/bin/codex")).toEqual(["AGENTS.md"]);
    expect(harness.instructionFilesFromHarness("claude")).toEqual([]);
    expect(harness.instructionFilesFromHarness("pi")).toEqual([]);
  });

  it("runs writable developer turns in yolo mode", async () => {
    const capture = join(tmpdir(), `zelio-codex-${randomUUID()}.jsonl`);
    try {
      await collect(
        runtime().spawn(process.cwd(), "do it", {
          env: { CODEX_FIXTURE_CAPTURE: capture },
        }),
      );
      const messages = readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> });
      const thread = messages.find((message) => message.method === "thread/start");
      const turn = messages.find((message) => message.method === "turn/start");

      expect(thread?.params).toMatchObject({
        sandbox: "danger-full-access",
        approvalPolicy: "never",
      });
      expect(turn?.params.sandboxPolicy).toEqual({ type: "dangerFullAccess" });
    } finally {
      rmSync(capture, { force: true });
    }
  });

  it("keeps read-only profiles sandboxed", async () => {
    const capture = join(tmpdir(), `zelio-codex-${randomUUID()}.jsonl`);
    try {
      await collect(
        runtime().spawn(process.cwd(), "review", {
          readOnly: true,
          env: { CODEX_FIXTURE_CAPTURE: capture },
        }),
      );
      const messages = readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> });
      const thread = messages.find((message) => message.method === "thread/start");
      const turn = messages.find((message) => message.method === "turn/start");

      expect(thread?.params).toMatchObject({ sandbox: "read-only", approvalPolicy: "never" });
      expect(turn?.params.sandboxPolicy).toEqual({ type: "readOnly", networkAccess: true });
    } finally {
      rmSync(capture, { force: true });
    }
  });

  it("resumes the thread id the board stored", async () => {
    const events = await collect(
      runtime().spawn(process.cwd(), "continue", {
        sessionId: "thr_existing",
        env: { CODEX_FIXTURE_REQUIRE_RESUME: "1" },
      }),
    );

    expect(events).toContainEqual({ type: "session", id: "thr_existing" });
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });
  });

  it("keeps going on the same thread when the board asks, then stops when it does not", async () => {
    // A completed turn is often a progress update, not the end of the work.
    // Ending the run there made every early stop a stall and every retry a
    // fresh thread that stopped the same way.
    const capture = join(tmpdir(), `zelio-codex-${randomUUID()}.jsonl`);
    try {
      const asked: number[] = [];
      const run = runtime().spawn(process.cwd(), "do it", {
        env: { CODEX_FIXTURE_CAPTURE: capture },
        continuationPrompt: async () => {
          asked.push(asked.length + 1);
          return asked.length === 1 ? "Keep going: the worktree has no changes yet." : undefined;
        },
      });
      const events = await collect(run);

      expect(asked).toEqual([1, 2]);
      const messages = readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> });
      const turns = messages.filter((message) => message.method === "turn/start");
      expect(turns).toHaveLength(2);
      expect(turns[1]!.params).toMatchObject({
        threadId: "thr_test",
        input: [{ type: "text", text: "Keep going: the worktree has no changes yet." }],
      });
      // One thread, never a second start.
      expect(messages.filter((message) => message.method === "thread/start")).toHaveLength(1);
      expect(events.filter((event) => event.type === "settled")).toHaveLength(2);
      // The board sums usage events, so each turn reports only its own share.
      const usage = events.filter((event) => event.type === "usage");
      expect(usage).toEqual([
        { type: "usage", input: 10, output: 3, cost: null },
        { type: "usage", input: 10, output: 3, cost: null },
      ]);
      expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });
    } finally {
      rmSync(capture, { force: true });
    }
  });

  it("never continues a read-only run, and treats a failing hook as no", async () => {
    let asked = 0;
    const readOnly = await collect(
      runtime().spawn(process.cwd(), "look", {
        readOnly: true,
        continuationPrompt: () => {
          asked += 1;
          return "keep going";
        },
      }),
    );
    expect(asked).toBe(0);
    expect(readOnly.filter((event) => event.type === "settled")).toHaveLength(1);

    const thrown = await collect(
      runtime().spawn(process.cwd(), "do it", {
        continuationPrompt: () => {
          throw new Error("gate failed");
        },
      }),
    );
    expect(thrown.filter((event) => event.type === "settled")).toHaveLength(1);
    expect(thrown.at(-1)).toMatchObject({ type: "exit", code: 0 });
  });

  it("reports a failed turn without pretending it completed", async () => {
    const events = await collect(
      runtime().spawn(process.cwd(), "fail", {
        env: { CODEX_FIXTURE_MODE: "fail" },
      }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "exit",
      code: 1,
      stderr: "fixture failed",
    });
    expect(events).not.toContainEqual({ type: "settled" });
  });

  it("lets Codex recover from a retryable error", async () => {
    const events = await collect(
      runtime().spawn(process.cwd(), "retry", { env: { CODEX_FIXTURE_MODE: "retry-error" } }),
    );
    expect(events).toContainEqual({ type: "settled" });
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });
  });

  it("reports a non-retryable error as a failure", async () => {
    const events = await collect(
      runtime().spawn(process.cwd(), "fail", { env: { CODEX_FIXTURE_MODE: "fatal-error" } }),
    );
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 1, stderr: "fixture error" });
    expect(events).not.toContainEqual({ type: "settled" });
  });

  it("steers the active turn in the same app-server process", async () => {
    const capture = join(tmpdir(), `zelio-codex-${randomUUID()}.jsonl`);
    try {
      const run = runtime().spawn(process.cwd(), "do it", {
        env: { CODEX_FIXTURE_MODE: "steering", CODEX_FIXTURE_CAPTURE: capture },
      });
      const iterator = run.events[Symbol.asyncIterator]();
      for (;;) {
        const next = await iterator.next();
        if (next.done) throw new Error("Codex turn ended before becoming steerable");
        if (next.value.type === "tool_start") break;
      }
      expect(await run.sendMessage?.("keep the diff focused")).toBe(true);
      await collect({
        ...run,
        events: {
          async *[Symbol.asyncIterator]() {
            for (;;) {
              const next = await iterator.next();
              if (next.done) return;
              yield next.value;
            }
          },
        },
      });

      const messages = readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> });
      expect(messages.find((message) => message.method === "turn/steer")?.params).toMatchObject({
        threadId: "thr_test",
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: "keep the diff focused" }],
      });
    } finally {
      rmSync(capture, { force: true });
    }
  });

  it("returns false when Codex rejects a steer or the run has ended", async () => {
    const rejected = runtime().spawn(process.cwd(), "do it", {
      env: { CODEX_FIXTURE_MODE: "steer-reject" },
    });
    const iterator = rejected.events[Symbol.asyncIterator]();
    for (;;) {
      const next = await iterator.next();
      if (next.done) throw new Error("Codex turn ended before becoming steerable");
      if (next.value.type === "tool_start") break;
    }
    expect(await rejected.sendMessage?.("wrong turn")).toBe(false);
    await collect({
      ...rejected,
      events: {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            const next = await iterator.next();
            if (next.done) return;
            yield next.value;
          }
        },
      },
    });
    expect(await rejected.sendMessage?.("after end")).toBe(false);

    const aborted = runtime().spawn(process.cwd(), "stop");
    aborted.abort();
    expect(await aborted.sendMessage?.("after abort")).toBe(false);
  });

  it("marks an abort as aborted and still ends the event stream", async () => {
    const run = runtime().spawn(process.cwd(), "stop");
    const events: AgentEvent[] = [];
    for await (const event of run.events) {
      events.push(event);
      if (event.type === "tool_start") run.abort();
    }

    expect(run.aborted).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "exit" });
  });

  it("kills an app-server that stays alive after abort", async () => {
    const pidFile = join(tmpdir(), `zelio-codex-${randomUUID()}.pid`);
    try {
      const run = runtime().spawn(process.cwd(), "stop", {
        env: { CODEX_FIXTURE_HANG_ON_CLOSE: "1", CODEX_FIXTURE_PIDFILE: pidFile },
      });
      for await (const event of run.events) {
        if (event.type === "tool_start") run.abort();
      }
      await new Promise((resolve) => setTimeout(resolve, 2_200));
      const pid = Number(readFileSync(pidFile, "utf8"));
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      rmSync(pidFile, { force: true });
    }
  });

  it("turns a missing Codex binary into a spawn error", async () => {
    const events = await collect(
      new CodexRuntime({ command: "/definitely/not/codex" }).spawn(process.cwd(), "hello"),
    );
    expect(events.at(-1)).toMatchObject({ type: "exit", code: null, spawnError: true });
  });

  it("lists Codex models through model/list", async () => {
    await expect(listCodexModels(fixture)).resolves.toEqual({
      models: ["gpt-6-astra"],
      error: null,
      // The fixture marks no model as the default.
      defaultModel: null,
    });
  });
});
