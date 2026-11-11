import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClaudePlanner } from "../src/orchestrator/claude-session.js";
import { runPlannerSession } from "../src/orchestrator/runtime.js";
import type { PlannerRequest, PlannerSession } from "../src/orchestrator/session.js";
import type { AgentEvent } from "../src/run/types.js";

const fixture = join(process.cwd(), "test/fixtures/fake-claude.mjs");
const captures: string[] = [];

interface Capture {
  argv?: string[];
  stdin?: string;
}

interface UserLine {
  type: string;
  message: { role: string; content: { type: string; text?: string; source?: unknown }[] };
}

function records(file: string): Capture[] {
  try {
    return readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Capture);
  } catch {
    return [];
  }
}

function argvOf(file: string): string[] {
  return records(file).find((entry) => entry.argv)?.argv ?? [];
}

function stdinLines(file: string): UserLine[] {
  return records(file)
    .filter((entry) => entry.stdin !== undefined)
    .map((entry) => JSON.parse(entry.stdin ?? "") as UserLine);
}

function valueOf(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

function configure(mode: string): string {
  const capture = join(tmpdir(), "zelio-claude-planner-" + randomUUID() + ".jsonl");
  captures.push(capture);
  vi.stubEnv("CLAUDE_FIXTURE_MODE", mode);
  vi.stubEnv("CLAUDE_FIXTURE_CAPTURE", capture);
  return capture;
}

function request(overrides: Partial<PlannerRequest> = {}): PlannerRequest {
  return {
    cwd: process.cwd(),
    systemPrompt: "PLANNER",
    prompt: "make a card",
    id: "plan-1",
    timeoutMs: 15_000,
    ...overrides,
  };
}

/** One reader over the session's single event stream, so turns can follow each other. */
function turns(session: PlannerSession): (stop: "settled" | "exit") => Promise<AgentEvent[]> {
  const iterator = session.events[Symbol.asyncIterator]();
  return async (stop) => {
    const seen: AgentEvent[] = [];
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop
      const next = await iterator.next();
      if (next.done) return seen;
      seen.push(next.value);
      if (next.value.type === stop || next.value.type === "exit") return seen;
    }
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const file of captures.splice(0)) rmSync(file, { force: true });
});

describe("Claude planner session", () => {
  it("streams a turn's text and tool events, then settles and exits when closed", async () => {
    configure("normal");
    const session = createClaudePlanner(fixture)(request());
    const next = turns(session);

    const seen = await next("settled");
    expect(seen[0]).toEqual({ type: "session", id: expect.any(String) });
    expect(seen).toContainEqual(
      expect.objectContaining({ type: "tool_start", tool: "bash", label: "Running cat a.txt" }),
    );
    expect(seen).toContainEqual({
      type: "tool_end",
      tool: "bash",
      isError: false,
      callId: "toolu_fixture",
    });
    const text = seen.map((event) => (event.type === "text" ? event.text : "")).join("");
    expect(text).toContain('"hello"');
    expect(seen.map((event) => event.type)).toContain("usage");
    expect(seen.at(-1)).toEqual({ type: "settled" });

    session.close();
    const ended = await next("exit");
    expect(ended.at(-1)).toMatchObject({ type: "exit", code: 0, timedOut: false });
  });

  it("reuses one process for a second prompt on the same session", async () => {
    const capture = configure("normal");
    const session = createClaudePlanner(fixture)(request());
    const next = turns(session);

    await next("settled");
    session.prompt("and again");
    const second = await next("settled");
    expect(second.at(-1)).toEqual({ type: "settled" });

    session.close();
    await next("exit");

    expect(records(capture).filter((entry) => entry.argv)).toHaveLength(1);
    const lines = stdinLines(capture);
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => line.message.content.at(-1)?.text)).toEqual([
      "make a card",
      "and again",
    ]);
  });

  it("passes the isolation, tool, effort, model and system prompt flags", async () => {
    const capture = configure("normal");
    const session = createClaudePlanner(
      fixture,
      "factory-model",
    )(request({ thinking: "high", systemPrompt: "PLANNER RULES", model: "request-model" }));
    const next = turns(session);
    await next("settled");
    session.close();
    await next("exit");

    const argv = argvOf(capture);
    expect(argv).toContain("--no-session-persistence");
    expect(argv).not.toContain("--bare");
    expect(argv).not.toContain("--session-id");
    expect(argv).not.toContain("--resume");
    expect(valueOf(argv, "--input-format")).toBe("stream-json");
    expect(valueOf(argv, "--output-format")).toBe("stream-json");
    expect(argv).toContain("--strict-mcp-config");
    expect(valueOf(argv, "--tools")).toBe("Read,Grep,Glob,WebSearch,WebFetch");
    expect(valueOf(argv, "--effort")).toBe("high");
    expect(valueOf(argv, "--model")).toBe("request-model");
    expect(valueOf(argv, "--append-system-prompt")).toBe("PLANNER RULES");
  });

  it("falls back to the factory model and no tools for a tool-free turn", async () => {
    const capture = configure("normal");
    const session = createClaudePlanner(fixture, "factory-model")(request({ noTools: true }));
    const next = turns(session);
    await next("settled");
    session.close();
    await next("exit");

    const argv = argvOf(capture);
    expect(valueOf(argv, "--model")).toBe("factory-model");
    expect(valueOf(argv, "--tools")).toBe("");
    expect(valueOf(argv, "--effort")).toBeUndefined();
  });

  it("sends images as base64 image blocks ahead of the text", async () => {
    const capture = configure("normal");
    const session = createClaudePlanner(fixture)(
      request({ images: [{ type: "image", data: "aGk=", mimeType: "image/png" }] }),
    );
    const next = turns(session);
    await next("settled");
    session.close();
    await next("exit");

    const [first] = stdinLines(capture);
    expect(first?.message.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } },
      { type: "text", text: "make a card" },
    ]);
  });

  it("surfaces an error result as a failed exit", async () => {
    configure("error");
    const session = createClaudePlanner(fixture)(request());
    const seen = await turns(session)("settled");

    expect(seen.at(-1)).toEqual({
      type: "exit",
      code: 1,
      stderr: "boom",
      timedOut: false,
    });
  });

  it("ends an aborted hang cleanly with a timed-out exit", async () => {
    configure("hang");
    const session = createClaudePlanner(fixture)(request());
    const seen: AgentEvent[] = [];
    for await (const event of session.events) {
      seen.push(event);
      // The init line marks the child as up, with its SIGINT handler installed.
      if (event.type === "session") session.abort();
      if (event.type === "exit") break;
    }

    expect(session.aborted).toBe(true);
    expect(seen.at(-1)).toMatchObject({ type: "exit", timedOut: true });
  });

  it("interrupts a running turn without ending the conversation, so a wrap-up can follow", async () => {
    const capture = configure("interruptible");
    const session = createClaudePlanner(fixture)(request());

    // The first turn starts a tool and waits; interrupt it from there.
    const iterator = session.events[Symbol.asyncIterator]();
    const first: AgentEvent[] = [];
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await iterator.next();
      if (done) break;
      first.push(value);
      if (value.type === "tool_start") session.interrupt();
      if (value.type === "settled" || value.type === "exit") break;
    }
    expect(first.at(-1)).toEqual({ type: "settled" });
    expect(first.some((event) => event.type === "exit")).toBe(false);

    // The same process answers the wrap-up.
    session.prompt("wrap up");
    const second: AgentEvent[] = [];
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await iterator.next();
      if (done) break;
      second.push(value);
      if (value.type === "settled" || value.type === "exit") break;
    }
    expect(second.at(-1)).toEqual({ type: "settled" });
    expect(second.some((event) => event.type === "text")).toBe(true);

    expect(records(capture).some((entry) => entry.stdin?.includes('"subtype":"interrupt"'))).toBe(
      true,
    );
    session.close();
  });

  it("does nothing when interrupted with no turn running", async () => {
    const capture = configure("normal");
    const session = createClaudePlanner(fixture)(request());
    await turns(session)("settled");
    session.interrupt();
    session.close();
    expect(records(capture).some((entry) => entry.stdin?.includes("control_request"))).toBe(false);
  });

  it("drives a full turn through runPlannerSession", async () => {
    const capture = configure("normal");
    const session = createClaudePlanner(fixture)(request());

    const text = await runPlannerSession(session, {
      budget: 2,
      timeoutMs: 15_000,
      command: "claude",
      systemPrompt: "PLANNER",
      prompt: "make a card",
    });

    expect(text).toContain('"hello"');
    expect(stdinLines(capture)).toHaveLength(1);
    expect(argvOf(capture)).toContain("--no-session-persistence");
  });
});
