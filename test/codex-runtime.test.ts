import { join } from "node:path";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { listCodexModels } from "../src/run/codex-client.js";
import { CodexRuntime } from "../src/run/codex-runtime.js";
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
    expect(events).toContainEqual({ type: "usage", input: 17, output: 3, cost: null });
    expect(events).toContainEqual({ type: "settled" });
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });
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
          "tools available in this Codex session",
        );
      } finally {
        rmSync(capture, { force: true });
      }
    },
  );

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
    });
  });
});
