import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PiRpcRuntime } from "../src/run/pi-rpc.js";

const fixture = join(process.cwd(), "test/fixtures/steer-harness.mjs");
const continuationFixture = join(process.cwd(), "test/fixtures/continuation-harness.mjs");
const made: string[] = [];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runtime(mode = "accept", messageTimeoutMs = 100): PiRpcRuntime {
  return new PiRpcRuntime({
    command: fixture,
    timeoutMs: 2_000,
    messageTimeoutMs,
  });
}

async function untilSettled(run: ReturnType<PiRpcRuntime["spawn"]>): Promise<void> {
  for await (const event of run.events) {
    if (event.type === "settled") return;
  }
}

function setup(mode = "repeat", timeoutMs = 2_000) {
  const dir = mkdtempSync(join(tmpdir(), "zelio-pi-continuation-"));
  made.push(dir);
  const capture = join(dir, "prompts.jsonl");
  const pi = new PiRpcRuntime({
    command: continuationFixture,
    timeoutMs,
    messageTimeoutMs: 100,
  });
  const env = { PI_CONTINUATION_MODE: mode, PI_CONTINUATION_CAPTURE: capture };
  return {
    pi,
    env,
    prompts: () =>
      readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as { pid: number; id: string; message: string; argv: string[] },
        ),
  };
}

describe("Pi RPC turn continuation", () => {
  it("continues acknowledged prompts in the same process and session until the caller stops", async () => {
    const { pi, env, prompts } = setup();
    let continuations = 0;
    const run = pi.spawn(process.cwd(), "original ticket", {
      env,
      sessionId: "same-ticket-session",
      continuationPrompt: () => (++continuations <= 2 ? "finish the original ticket" : undefined),
    });
    const events = [];
    for await (const event of run.events) events.push(event);

    expect(prompts().map((prompt) => prompt.message)).toEqual([
      "original ticket",
      "finish the original ticket",
      "finish the original ticket",
    ]);
    expect(new Set(prompts().map((prompt) => prompt.pid)).size).toBe(1);
    expect(prompts().every((prompt) => prompt.argv.includes("same-ticket-session"))).toBe(true);
    expect(new Set(prompts().map((prompt) => prompt.id)).size).toBe(3);
    expect(events.filter((event) => event.type === "settled")).toHaveLength(3);
    expect(events.at(-1)).toEqual({ type: "exit", code: 0, stderr: "", timedOut: false });
  });

  it.each(["reject", "unacknowledged", "handled"])(
    "closes instead of hanging or resending when a continuation is %s",
    async (mode) => {
      const { pi, env, prompts } = setup(mode);
      const continuationPrompt = vi.fn(() => "continue");
      const run = pi.spawn(process.cwd(), "ticket", { env, continuationPrompt });
      const events = [];
      for await (const event of run.events) events.push(event);
      expect(continuationPrompt).toHaveBeenCalledTimes(1);
      expect(prompts()).toHaveLength(2);
      expect(events.at(-1)).toEqual({ type: "exit", code: 0, stderr: "", timedOut: false });
    },
  );

  it.each(["provider-error", "aborted", "crash"])(
    "does not continue a turn that ends with %s",
    async (mode) => {
      const { pi, env, prompts } = setup(mode);
      const continuationPrompt = vi.fn(() => "continue");
      const run = pi.spawn(process.cwd(), "ticket", { env, continuationPrompt });
      for await (const event of run.events) {
        if (event.type === "exit") expect(event.timedOut).toBe(false);
      }
      expect(continuationPrompt).not.toHaveBeenCalled();
      expect(prompts()).toHaveLength(1);
    },
  );

  it("does not continue read-only runs", async () => {
    const { pi, env, prompts } = setup();
    const continuationPrompt = vi.fn(() => "continue");
    const run = pi.spawn(process.cwd(), "review", { env, readOnly: true, continuationPrompt });
    for await (const event of run.events) {
      if (event.type === "exit") expect(event.timedOut).toBe(false);
    }
    expect(continuationPrompt).not.toHaveBeenCalled();
    expect(prompts()).toHaveLength(1);
  });

  it("does not continue after cancellation", async () => {
    const { pi, env, prompts } = setup("hold-first");
    const continuationPrompt = vi.fn(() => "continue");
    const run = pi.spawn(process.cwd(), "ticket", { env, continuationPrompt });
    for await (const event of run.events) {
      if (event.type === "text") run.abort();
    }
    expect(run.aborted).toBe(true);
    expect(continuationPrompt).not.toHaveBeenCalled();
    expect(prompts()).toHaveLength(1);
  });

  it("honors cancellation while deciding whether to continue", async () => {
    const { pi, env, prompts } = setup();
    const run = pi.spawn(process.cwd(), "ticket", {
      env,
      continuationPrompt: () => {
        run.abort();
        return "must not be submitted";
      },
    });
    for await (const event of run.events) {
      if (event.type === "exit") expect(event.timedOut).toBe(false);
    }
    expect(run.aborted).toBe(true);
    expect(prompts()).toHaveLength(1);
  });

  it("continues when an async continuation hook resolves with a prompt", async () => {
    const { pi, env, prompts } = setup();
    let continuations = 0;
    const run = pi.spawn(process.cwd(), "original ticket", {
      env,
      continuationPrompt: async () => {
        await sleep(50);
        return ++continuations <= 2 ? "finish the original ticket" : undefined;
      },
    });
    const events = [];
    for await (const event of run.events) events.push(event);

    expect(prompts().map((prompt) => prompt.message)).toEqual([
      "original ticket",
      "finish the original ticket",
      "finish the original ticket",
    ]);
    expect(new Set(prompts().map((prompt) => prompt.pid)).size).toBe(1);
    expect(events.filter((event) => event.type === "settled")).toHaveLength(3);
    expect(events.at(-1)).toEqual({ type: "exit", code: 0, stderr: "", timedOut: false });
  });

  it("ends the run normally when an async continuation hook resolves undefined", async () => {
    const { pi, env, prompts } = setup();
    const continuationPrompt = vi.fn(async () => {
      await sleep(50);
      return undefined;
    });
    const run = pi.spawn(process.cwd(), "ticket", { env, continuationPrompt });
    const events = [];
    for await (const event of run.events) events.push(event);

    expect(continuationPrompt).toHaveBeenCalledTimes(1);
    expect(prompts()).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "exit", code: 0, stderr: "", timedOut: false });
  });

  it("treats a rejected async continuation hook as no continuation", async () => {
    const { pi, env, prompts } = setup();
    const continuationPrompt = vi.fn(async () => {
      await sleep(10);
      throw new Error("check command crashed");
    });
    const run = pi.spawn(process.cwd(), "ticket", { env, continuationPrompt });
    const events = [];
    for await (const event of run.events) events.push(event);

    expect(continuationPrompt).toHaveBeenCalledTimes(1);
    expect(prompts()).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "exit", code: 0, stderr: "", timedOut: false });
  });

  it("sends no continuation when aborted while the async hook is pending", async () => {
    const { pi, env, prompts } = setup();
    let hookDone: Promise<unknown> = Promise.resolve();
    const run = pi.spawn(process.cwd(), "ticket", {
      env,
      continuationPrompt: () => {
        hookDone = sleep(50);
        return hookDone.then(() => "must not be submitted");
      },
    });
    for await (const event of run.events) {
      if (event.type === "settled") run.abort();
      if (event.type === "exit") expect(event.timedOut).toBe(false);
    }
    await hookDone;
    await sleep(20);
    expect(run.aborted).toBe(true);
    expect(prompts()).toHaveLength(1);
  });

  it("keeps a developer turn alive while it talks and times out a read-only one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const outcome = async (readOnly: boolean) => {
        const { pi, env } = setup("trickle", 1_000);
        const run = pi.spawn(process.cwd(), "ticket", { env, readOnly });
        let last;
        for await (const event of run.events) {
          last = event;
          // Each record is 600ms apart on the board's clock: 3s in all, past a 1s budget.
          if (event.type === "text") await vi.advanceTimersByTimeAsync(600);
        }
        return last;
      };

      expect(await outcome(false)).toMatchObject({ type: "exit", code: 0, timedOut: false });
      expect(await outcome(true)).toMatchObject({ type: "exit", timedOut: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the developer's clock while the board runs its checks between turns", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { pi, env } = setup("repeat", 1_000);
      let calls = 0;
      const run = pi.spawn(process.cwd(), "ticket", {
        env,
        continuationPrompt: async () => {
          if (++calls > 1) return undefined;
          await vi.advanceTimersByTimeAsync(60_000);
          return "fix the failing check";
        },
      });
      const events = [];
      for await (const event of run.events) events.push(event);

      expect(calls).toBe(2);
      expect(events.filter((event) => event.type === "settled")).toHaveLength(2);
      expect(events.at(-1)).toMatchObject({ type: "exit", code: 0, timedOut: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("times out a continued turn that goes silent", async () => {
    const { pi, env } = setup("hold-continuation", 2_000);
    const continuationPrompt = vi.fn(() => "continue");
    const run = pi.spawn(process.cwd(), "ticket", { env, continuationPrompt });
    const events = [];
    for await (const event of run.events) events.push(event);
    expect(continuationPrompt).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toMatchObject({ type: "exit", timedOut: true });
  });
});

describe("Pi RPC tool allow-list", () => {
  it("loads native skills only when enabled for a writable run", async () => {
    const { pi, env, prompts } = setup();
    for (const options of [{}, { nativeSkills: true }, { nativeSkills: true, readOnly: true }]) {
      const run = pi.spawn(process.cwd(), "work", {
        env,
        systemPrompt: "custom system prompt",
        ...options,
      });
      for await (const event of run.events) void event;
    }

    const captures = prompts();
    expect(captures[0]!.argv).toContain("--no-skills");
    expect(captures[1]!.argv).not.toContain("--no-skills");
    expect(captures[1]!.argv).toContain("--system-prompt");
    expect(captures[1]!.argv[captures[1]!.argv.indexOf("--system-prompt") + 1]).toBe(
      "custom system prompt",
    );
    expect(captures[2]!.argv).toContain("--no-skills");
  });

  it("passes an explicit tool list to --tools instead of the developer set", async () => {
    const { pi, env, prompts } = setup();
    const run = pi.spawn(process.cwd(), "lead", {
      env,
      readOnly: true,
      tools: ["read", "grep", "find", "ls"],
    });
    for await (const event of run.events) void event;

    const argv = prompts()[0]!.argv;
    const index = argv.indexOf("--tools");
    expect(index).toBeGreaterThan(-1);
    expect(argv[index + 1]).toBe("read,grep,find,ls");
  });
});

describe("Pi RPC steering", () => {
  it("returns true only after pi acknowledges a steer in the active process", async () => {
    const run = runtime().spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "accept" },
    });
    const iterator = run.events[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toEqual({ type: "text", text: "ready" });
    const accepted = await run.sendMessage?.("please focus on the parser");
    expect(accepted).toBe(true);
    run.abort();
  });

  it("returns false for a rejected or unacknowledged steer", async () => {
    const rejected = runtime("reject").spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "reject" },
    });
    expect(await rejected.sendMessage?.("change direction")).toBe(false);
    rejected.abort();

    const timedOut = runtime("timeout", 20).spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "timeout" },
    });
    expect(await timedOut.sendMessage?.("change direction")).toBe(false);
    timedOut.abort();
  });

  it("returns false after the turn settles or the process ends", async () => {
    const settled = runtime("settled").spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "settled" },
    });
    await untilSettled(settled);
    expect(await settled.sendMessage?.("too late")).toBe(false);

    const ending = runtime("exit").spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "exit" },
    });
    expect(await ending.sendMessage?.("process is ending")).toBe(false);
  });

  it("settles an outstanding steer as false when aborted", async () => {
    const run = runtime("timeout", 1_000).spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "timeout" },
    });
    const pending = run.sendMessage?.("follow up");
    run.abort();
    expect(await pending).toBe(false);
  });
});
