import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClaudeRuntime, claudeSessionExists } from "../src/run/claude-runtime.js";
import { CODING_AGENT_PROMPT } from "../src/run/prompt.js";
import type { AgentEvent, AgentRun } from "../src/run/types.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const WAIT = { timeout: 15_000 };
const SESSION = "11111111-2222-4333-8444-555555555555";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "claude-runtime-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function collect(run: AgentRun): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of run.events) events.push(event);
  return events;
}

interface Capture {
  argv: string[] | undefined;
  stdin: { type?: string; message?: { content?: { text?: string }[] } }[];
}

/** Reads what the fake CLI recorded: its argv once, then every stdin line. */
function readCapture(file: string): Capture {
  const entries = existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as { argv?: string[]; stdin?: string })
    : [];
  const stdin = entries.flatMap((entry) =>
    entry.stdin === undefined ? [] : [JSON.parse(entry.stdin) as Capture["stdin"][number]],
  );
  return { argv: entries.find((entry) => entry.argv)?.argv, stdin };
}

const textOf = (line: Capture["stdin"][number] | undefined): string | undefined =>
  line?.message?.content?.[0]?.text;

function valueAfter(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

/** Runs the fake CLI in a fresh config dir and capture file. */
function setup(mode?: string) {
  const dir = tempDir();
  const capture = join(dir, "capture.jsonl");
  const configDir = join(dir, "config");
  mkdirSync(configDir);
  const env: Record<string, string> = { CLAUDE_FIXTURE_CAPTURE: capture };
  if (mode !== undefined) env.CLAUDE_FIXTURE_MODE = mode;
  const runtime = new ClaudeRuntime({ command: FAKE, configDir, timeoutMs: 20_000 });
  return { dir, capture, configDir, env, runtime };
}

describe("Claude ticket runtime", () => {
  it("maps a normal turn to the board's events and finishes", async () => {
    const { capture, env, runtime } = setup();
    const events = await collect(
      runtime.spawn(process.cwd(), "name the file", { env, sessionId: SESSION }),
    );

    expect(events).toContainEqual({ type: "session", id: SESSION });
    const text = events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join("");
    expect(text).toContain("single word");
    expect(events).toContainEqual(expect.objectContaining({ type: "tool_start", tool: "bash" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "tool_end", tool: "bash" }));
    expect(events).toContainEqual({
      type: "usage",
      input: expect.any(Number),
      output: expect.any(Number),
      cost: 0.00630838,
    });
    expect(events).toContainEqual({ type: "settled" });

    const last = events.at(-1);
    expect(last).toMatchObject({ type: "exit", code: 0, stderr: "", timedOut: false });
    expect(events.filter((event) => event.type === "exit")).toHaveLength(1);
    expect(existsSync(capture)).toBe(true);
  });

  it("builds the isolated argv with the default developer tools", async () => {
    const { capture, env, runtime } = setup();
    await collect(
      runtime.spawn(process.cwd(), "work", {
        env,
        sessionId: SESSION,
        model: "claude-haiku-5-5",
        thinking: "high",
        systemPrompt: "custom prompt",
      }),
    );

    const { argv } = readCapture(capture);
    expect(argv).toBeDefined();
    const args = argv ?? [];
    expect(args).not.toContain("--bare");
    for (const flag of [
      "-p",
      "--input-format",
      "--output-format",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-chrome",
    ]) {
      expect(args).toContain(flag);
    }
    expect(valueAfter(args, "--tools")).toBe("Read,Bash,Edit,Write,Grep,Glob");
    expect(valueAfter(args, "--model")).toBe("claude-haiku-5-5");
    expect(valueAfter(args, "--effort")).toBe("high");
    expect(valueAfter(args, "--append-system-prompt")).toBe("custom prompt");
    expect(valueAfter(args, "--session-id")).toBe(SESSION);
  });

  it("uses the coding prompt and maps minimal thinking to low effort", async () => {
    const { capture, env, runtime } = setup();
    await collect(
      runtime.spawn(process.cwd(), "work", {
        env,
        sessionId: SESSION,
        thinking: "minimal",
      }),
    );

    const args = readCapture(capture).argv ?? [];
    expect(valueAfter(args, "--effort")).toBe("low");
    expect(valueAfter(args, "--append-system-prompt")).toBe(CODING_AGENT_PROMPT);
  });

  it("gives a read-only run only the read tools", async () => {
    const { capture, env, runtime } = setup();
    await collect(
      runtime.spawn(process.cwd(), "look", { env, sessionId: SESSION, readOnly: true }),
    );

    expect(valueAfter(readCapture(capture).argv ?? [], "--tools")).toBe("Read,Grep,Glob");
  });

  it("enables native skills only for writable runs with read access", async () => {
    const { capture, env, runtime } = setup();
    await collect(runtime.spawn(process.cwd(), "work", { env, nativeSkills: true }));
    const args = readCapture(capture).argv ?? [];
    expect(valueAfter(args, "--setting-sources")).toBe("user,project");
    expect(args).not.toContain("--disable-slash-commands");
    expect(valueAfter(args, "--tools")).toBe("Read,Bash,Edit,Write,Grep,Glob,Skill");
  });

  it("keeps explicit tool restrictions and does not add Skill without read", async () => {
    const { capture, env, runtime } = setup();
    await collect(runtime.spawn(process.cwd(), "work", { env, nativeSkills: true, tools: [] }));
    const args = readCapture(capture).argv ?? [];
    expect(valueAfter(args, "--tools")).toBe("");
    expect(valueAfter(args, "--setting-sources")).toBe("user,project");
  });

  it("keeps read-only runs isolated even when native skills were requested", async () => {
    const { capture, env, runtime } = setup();
    await collect(
      runtime.spawn(process.cwd(), "look", { env, nativeSkills: true, readOnly: true }),
    );
    const args = readCapture(capture).argv ?? [];
    expect(valueAfter(args, "--setting-sources")).toBe("");
    expect(args).not.toContain("--settings");
    expect(args).toContain("--disable-slash-commands");
    expect(valueAfter(args, "--tools")).toBe("Read,Grep,Glob");
  });

  it("strips write tools from an explicit tool list on a read-only run", async () => {
    const { capture, env, runtime } = setup();
    await collect(
      runtime.spawn(process.cwd(), "look", {
        env,
        sessionId: SESSION,
        readOnly: true,
        tools: ["read", "bash", "edit", "grep"],
      }),
    );

    expect(valueAfter(readCapture(capture).argv ?? [], "--tools")).toBe("Read,Grep");
  });

  it("creates a session id that has no transcript yet", async () => {
    const { capture, env, runtime } = setup();
    await collect(runtime.spawn(process.cwd(), "work", { env, sessionId: SESSION }));

    const args = readCapture(capture).argv ?? [];
    expect(valueAfter(args, "--session-id")).toBe(SESSION);
    expect(args).not.toContain("--resume");
    expect(args).not.toContain("--no-session-persistence");
  });

  it("resumes a session id whose transcript exists", async () => {
    const { capture, env, runtime, configDir } = setup();
    const projectDir = join(configDir, "projects", "-some-project");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(join(projectDir, `${SESSION}.jsonl`), "{}\n");
    await collect(runtime.spawn(process.cwd(), "again", { env, sessionId: SESSION }));

    const args = readCapture(capture).argv ?? [];
    expect(valueAfter(args, "--resume")).toBe(SESSION);
    expect(args).not.toContain("--session-id");
  });

  it("disables session persistence when no session id is given", async () => {
    const { capture, env, runtime } = setup();
    await collect(runtime.spawn(process.cwd(), "work", { env }));

    const args = readCapture(capture).argv ?? [];
    expect(args).toContain("--no-session-persistence");
    expect(args).not.toContain("--session-id");
    expect(args).not.toContain("--resume");
  });

  it("sends the prompt as the first user message on stdin", async () => {
    const { capture, env, runtime } = setup();
    await collect(runtime.spawn(process.cwd(), "name the file", { env, sessionId: SESSION }));

    const { stdin } = readCapture(capture);
    expect(stdin[0]?.type).toBe("user");
    expect(textOf(stdin[0])).toBe("name the file");
  });

  it("ends with one exit event carrying the error text of an error result", async () => {
    const { env, runtime } = setup("error");
    const events = await collect(runtime.spawn(process.cwd(), "fail", { env, sessionId: SESSION }));

    const exits = events.filter((event) => event.type === "exit");
    expect(exits).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 1, stderr: "boom", timedOut: false });
  });

  it("aborts a hung run, ends the stream and kills the child", async () => {
    const { dir, env, configDir } = setup("hang");
    const pidFile = join(dir, "pid");
    const wrapper = join(dir, "claude-wrapper.sh");
    writeFileSync(
      wrapper,
      `#!/bin/sh\necho $$ > '${pidFile}'\nexec '${process.execPath}' '${FAKE}' "$@"\n`,
      { mode: 0o755 },
    );
    const runtime = new ClaudeRuntime({ command: wrapper, configDir, timeoutMs: 20_000 });
    const run = runtime.spawn(process.cwd(), "hang", { env, sessionId: SESSION });
    const events = collect(run);

    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), WAIT);
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    run.abort();

    const finished = await events;
    expect(run.aborted).toBe(true);
    expect(finished.at(-1)).toEqual({
      type: "exit",
      code: null,
      stderr: "",
      timedOut: false,
      spawnError: false,
    });
    await vi.waitFor(() => {
      expect(() => process.kill(pid, 0)).toThrow();
    }, WAIT);
  });

  it("ends a hung run as timed out when the timeout passes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { env, configDir } = setup("hang");
      const runtime = new ClaudeRuntime({ command: FAKE, configDir, timeoutMs: 100 });
      const events = runtime
        .spawn(process.cwd(), "hang", { env, sessionId: SESSION })
        .events[Symbol.asyncIterator]();
      // The clock moves only once the CLI has spoken, so a slow start under load is not a timeout.
      expect((await events.next()).value).toMatchObject({ type: "session", id: SESSION });
      await vi.advanceTimersByTimeAsync(101);

      let last: AgentEvent | undefined;
      for (let next = await events.next(); !next.done; next = await events.next())
        last = next.value;
      expect(last).toEqual(expect.objectContaining({ type: "exit", timedOut: true }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a developer turn alive while it talks and times out a read-only one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const outcome = async (readOnly: boolean) => {
        const { configDir, env } = setup("trickle");
        const runtime = new ClaudeRuntime({ command: FAKE, configDir, timeoutMs: 1_000 });
        const run = runtime.spawn(process.cwd(), "go", { env, sessionId: SESSION, readOnly });
        const events: AgentEvent[] = [];
        for await (const event of run.events) {
          events.push(event);
          // Each line is 600ms apart on the board's clock: 3s in all, past a 1s budget.
          if (event.type === "text") await vi.advanceTimersByTimeAsync(600);
        }
        return events.at(-1);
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
      const { configDir, env } = setup();
      const runtime = new ClaudeRuntime({ command: FAKE, configDir, timeoutMs: 1_000 });
      let calls = 0;
      const events = await collect(
        runtime.spawn(process.cwd(), "first", {
          env,
          sessionId: SESSION,
          continuationPrompt: async () => {
            if (++calls > 1) return undefined;
            await vi.advanceTimersByTimeAsync(60_000);
            return "fix the failing check";
          },
        }),
      );

      expect(calls).toBe(2);
      expect(events.filter((event) => event.type === "settled")).toHaveLength(2);
      expect(events.at(-1)).toMatchObject({ type: "exit", code: 0, timedOut: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("queues a follow-up message on stdin and refuses it after the run ended", async () => {
    const { capture, env, runtime } = setup("hang");
    const run = runtime.spawn(process.cwd(), "first", { env, sessionId: SESSION });
    const events = collect(run);

    await vi.waitFor(() => expect(readCapture(capture).stdin).toHaveLength(1), WAIT);
    expect(await run.sendMessage?.("second")).toBe(true);
    await vi.waitFor(() => expect(readCapture(capture).stdin).toHaveLength(2), WAIT);
    expect(textOf(readCapture(capture).stdin[1])).toBe("second");

    run.abort();
    await events;
    expect(await run.sendMessage?.("late")).toBe(false);
  });

  it("runs a second turn when the continuation prompt returns a string", async () => {
    const { capture, env, runtime } = setup();
    const answers = ["keep going", undefined];
    const events = await collect(
      runtime.spawn(process.cwd(), "first", {
        env,
        sessionId: SESSION,
        continuationPrompt: () => answers.shift(),
      }),
    );

    expect(events.filter((event) => event.type === "settled")).toHaveLength(2);
    expect(events.filter((event) => event.type === "exit")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0, stderr: "", timedOut: false });
    const { stdin } = readCapture(capture);
    expect(stdin).toHaveLength(2);
    expect(textOf(stdin[1])).toBe("keep going");
  });

  it("ends after one turn when the continuation prompt is undefined or rejects", async () => {
    const { capture, env, runtime } = setup();
    const events = await collect(
      runtime.spawn(process.cwd(), "first", {
        env,
        sessionId: SESSION,
        continuationPrompt: () => Promise.reject(new Error("no more work")),
      }),
    );

    expect(events.filter((event) => event.type === "settled")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0, stderr: "", timedOut: false });
    expect(readCapture(capture).stdin).toHaveLength(1);
  });

  it("reports a spawn failure for a command that does not exist", async () => {
    const { env, configDir } = setup();
    const runtime = new ClaudeRuntime({
      command: join(configDir, "no-such-claude-binary"),
    });
    const events = await collect(runtime.spawn(process.cwd(), "work", { env, sessionId: SESSION }));

    expect(events).toEqual([
      expect.objectContaining({ type: "exit", spawnError: true, timedOut: false }),
    ]);
  });
});

describe("claudeSessionExists", () => {
  it("finds a transcript in any project directory and is false otherwise", () => {
    const configDir = tempDir();
    expect(claudeSessionExists(SESSION, configDir)).toBe(false);

    mkdirSync(join(configDir, "projects", "a"), { recursive: true });
    writeFileSync(join(configDir, "projects", "a", `${SESSION}.jsonl`), "{}\n");
    expect(claudeSessionExists(SESSION, configDir)).toBe(true);
    expect(claudeSessionExists("other", configDir)).toBe(false);
    expect(claudeSessionExists(SESSION, join(configDir, "missing"))).toBe(false);
  });
});
