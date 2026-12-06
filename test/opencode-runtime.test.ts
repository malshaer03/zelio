import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { HarnessRuntime } from "../src/run/harness-runtime.js";
import {
  OpencodeRuntime,
  OpencodeStreamMapper,
  opencodeArgs,
  opencodeSessionId,
} from "../src/run/opencode-runtime.js";
import { CODING_AGENT_PROMPT } from "../src/run/prompt.js";
import type { AgentEvent, AgentRun } from "../src/run/types.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-opencode.mjs", import.meta.url));

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function collect(run: AgentRun): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of run.events) events.push(event);
  return events;
}

function setup(mode?: string) {
  const dir = mkdtempSync(join(tmpdir(), "opencode-runtime-"));
  dirs.push(dir);
  const capture = join(dir, "capture.jsonl");
  const env: Record<string, string> = {
    OPENCODE_FIXTURE_CAPTURE: capture,
    ZELIO_TICKET_TOKEN: "ticket-token",
  };
  if (mode !== undefined) env.OPENCODE_FIXTURE_MODE = mode;
  const runtime = new OpencodeRuntime({ command: FAKE, timeoutMs: 20_000 });
  const calls = (): { argv: string[]; token: string | null }[] =>
    existsSync(capture)
      ? readFileSync(capture, "utf8")
          .split("\n")
          .filter((line) => line.trim() !== "")
          .map((line) => JSON.parse(line) as { argv: string[]; token: string | null })
      : [];
  return { dir, env, runtime, calls };
}

const valueAfter = (argv: readonly string[], flag: string): string | undefined => {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
};

describe("OpenCode ticket runtime", () => {
  it("maps one turn to the board's events, reports its session and finishes", async () => {
    const { env, runtime, calls, dir } = setup();
    const events = await collect(runtime.spawn(dir, "name the file", { env, model: "a/b" }));

    const session = events.find((event) => event.type === "session");
    expect(session).toMatchObject({ type: "session" });
    const id = (session as { id: string }).id;
    expect(id).toMatch(/^ses_[0-9a-f]{26}$/);

    expect(events).toContainEqual({
      type: "tool_start",
      tool: "bash",
      args: { command: "cat a.txt" },
      label: "Running cat a.txt",
      callId: "call_1",
    });
    expect(events).toContainEqual({
      type: "tool_output",
      tool: "bash",
      text: "hello\n",
      callId: "call_1",
    });
    expect(events).toContainEqual({
      type: "tool_end",
      tool: "read",
      isError: true,
      callId: "call_2",
    });
    expect(events).toContainEqual({ type: "text", text: "done" });
    expect(events).toContainEqual({ type: "usage", input: 130, output: 25, cost: 0.0125 });
    expect(events.at(-2)).toEqual({ type: "settled" });
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0, timedOut: false });

    const [call] = calls();
    expect(call!.token).toBe("ticket-token");
    expect(call!.argv.slice(0, 4)).toEqual(["run", "--standalone", "--format", "json"]);
    expect(valueAfter(call!.argv, "--session")).toBe(id);
    expect(valueAfter(call!.argv, "--model")).toBe("a/b");
    expect(call!.argv).toContain("--auto");
    // A fresh session reads the board's prompt ahead of the message.
    expect(call!.argv.at(-1)).toBe(`${CODING_AGENT_PROMPT}\n\n---\n\nname the file`);
  });

  it("runs a continuation as a second process on the same session", async () => {
    const { env, runtime, calls, dir } = setup();
    let asked = 0;
    const events = await collect(
      runtime.spawn(dir, "start", {
        env,
        sessionId: "ses_existing0001",
        continuationPrompt: () => (asked++ === 0 ? "keep going" : undefined),
      }),
    );

    expect(events.filter((event) => event.type === "settled")).toHaveLength(2);
    expect(events).toContainEqual({ type: "session", id: "ses_existing0001" });
    const argvs = calls().map((call) => call.argv);
    expect(argvs).toHaveLength(2);
    expect(argvs.map((argv) => valueAfter(argv, "--session"))).toEqual([
      "ses_existing0001",
      "ses_existing0001",
    ]);
    // A resumed session already has the board's prompt.
    expect(argvs[0]!.at(-1)).toBe("start");
    expect(argvs[1]!.at(-1)).toBe("keep going");
  });

  it("delivers a message sent mid-turn as the next turn", async () => {
    const { env, runtime, calls, dir } = setup();
    const run = runtime.spawn(dir, "start", { env, sessionId: "ses_queued0001" });
    expect(await run.sendMessage!("also check b.txt")).toBe(true);
    await collect(run);
    expect(calls().map((call) => call.argv.at(-1))).toEqual(["start", "also check b.txt"]);
  });

  it("fails the run with the error OpenCode reported", async () => {
    const { env, runtime, dir } = setup("fail");
    const events = await collect(runtime.spawn(dir, "start", { env }));
    expect(events.some((event) => event.type === "settled")).toBe(false);
    expect(events.at(-1)).toMatchObject({
      type: "exit",
      code: 1,
      stderr: expect.stringContaining("Insufficient Balance"),
    });
  });

  it("stops a hung turn on abort", async () => {
    const { env, runtime, dir } = setup("hang");
    const run = runtime.spawn(dir, "start", { env });
    const done = collect(run);
    run.abort();
    const events = await done;
    expect(run.aborted).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "exit", code: null });
  });

  it("is chosen by HarnessRuntime and reads AGENTS.md itself", () => {
    const runtime = new HarnessRuntime();
    expect(runtime.sessionIdFromHarness("/usr/local/bin/opencode")).toBe(true);
    expect(runtime.instructionFilesFromHarness("opencode")).toEqual(["AGENTS.md"]);
  });
});

describe("OpenCode arguments and session ids", () => {
  it("runs read-only jobs on the plan agent without auto-approval", () => {
    const args = opencodeArgs({ sessionId: "ses_x", readOnly: true, message: "look" });
    expect(args).toContain("--agent");
    expect(valueAfter(args, "--agent")).toBe("plan");
    expect(args).not.toContain("--auto");
  });

  it("keeps a message that starts with a dash from reading as a flag", () => {
    expect(opencodeArgs({ sessionId: "ses_x", message: "--help" }).at(-1)).toBe(" --help");
  });

  it("keeps ses ids and prefixes the board's own ids", () => {
    expect(opencodeSessionId("ses_abc")).toBe("ses_abc");
    expect(opencodeSessionId("11111111-2222-4333")).toBe("ses_1111111122224333");
    expect(opencodeSessionId()).toMatch(/^ses_[0-9a-f]{26}$/);
  });

  it("ignores lines that are not JSON and keeps error messages", () => {
    const mapper = new OpencodeStreamMapper();
    expect(mapper.push("not json")).toEqual([]);
    expect(mapper.push('{"type":"error","error":{"message":"boom"}}')).toEqual([]);
    expect(mapper.errors).toEqual(["boom"]);
  });
});
