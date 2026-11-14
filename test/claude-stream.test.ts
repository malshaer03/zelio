import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  ClaudeStreamMapper,
  claudeArgs,
  claudeEffort,
  claudeToolNames,
  userMessageLine,
} from "../src/run/claude-stream.js";
import type { AgentEvent } from "../src/run/types.js";

const SESSION = "sess-1";
const BASH_ID = "toolu_fixture";

const fixture = readFileSync(new URL("./fixtures/claude-session.jsonl", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => line.replaceAll("SESSION_ID", SESSION));

function mapLines(lines: readonly string[], mapper = new ClaudeStreamMapper()): AgentEvent[] {
  return lines.flatMap((line) => mapper.push(line));
}

const assistantTool = (name: string, input: unknown, id = "t1", parent: string | null = null) =>
  JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name, input }] },
    parent_tool_use_id: parent,
  });

const toolResult = (id: string, content: unknown, isError: boolean, parent: string | null = null) =>
  JSON.stringify({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] },
    parent_tool_use_id: parent,
  });

const textDelta = (text: string, parent: string | null = null) =>
  JSON.stringify({
    type: "stream_event",
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    parent_tool_use_id: parent,
  });

const BASE_ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--setting-sources",
  "",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--no-chrome",
  "--permission-mode",
  "bypassPermissions",
];

describe("ClaudeStreamMapper", () => {
  it("maps the recorded session in order", () => {
    const mapper = new ClaudeStreamMapper();
    const events = mapLines(fixture, mapper);

    expect(events).toEqual([
      { type: "session", id: SESSION },
      {
        type: "tool_start",
        tool: "bash",
        args: { command: "cat a.txt" },
        label: "Running cat a.txt",
        callId: BASH_ID,
      },
      { type: "tool_end", tool: "bash", isError: false, callId: BASH_ID },
      { type: "text", text: "`a" },
      { type: "text", text: ".txt` contains the" },
      { type: "text", text: " single word" },
      { type: "text", text: ' "hello".' },
      { type: "usage", input: 59512, output: 98, cost: 0.00630838 },
      { type: "settled" },
    ]);
    expect(mapper.sessionId).toBe(SESSION);
  });

  it("reports an is_error result as an exit", () => {
    const mapper = new ClaudeStreamMapper();
    const events = mapLines(
      [
        JSON.stringify({ type: "system", subtype: "init", session_id: SESSION }),
        JSON.stringify({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          result: "boom",
          session_id: SESSION,
        }),
      ],
      mapper,
    );
    expect(events).toEqual([
      { type: "session", id: SESSION },
      { type: "exit", code: 1, stderr: "boom", timedOut: false },
    ]);
  });

  it("announces the session once per process", () => {
    const mapper = new ClaudeStreamMapper();
    const init = JSON.stringify({ type: "system", subtype: "init", session_id: SESSION });
    expect(mapper.push(init)).toEqual([{ type: "session", id: SESSION }]);
    expect(mapper.push(init)).toEqual([]);
  });

  it("does not duplicate text that the assistant message repeats", () => {
    const mapper = new ClaudeStreamMapper();
    expect(
      mapper.push(
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "text", text: "already streamed" }] },
          parent_tool_use_id: null,
        }),
      ),
    ).toEqual([]);
    expect(mapper.push(textDelta("streamed"))).toEqual([{ type: "text", text: "streamed" }]);
  });

  it("ignores subagent traffic", () => {
    const mapper = new ClaudeStreamMapper();
    const subagent = "toolu_sub";
    expect(mapper.push(textDelta("inner", subagent))).toEqual([]);
    expect(mapper.push(assistantTool("Bash", { command: "ls" }, "t9", subagent))).toEqual([]);
    expect(mapper.push(toolResult("t9", "out", true, subagent))).toEqual([]);
  });

  it("ignores invalid and blank lines without losing later events", () => {
    const mapper = new ClaudeStreamMapper();
    const events = mapLines(["", "   ", "not json", "[1,2]", "null", '"text"'], mapper);
    expect(events).toEqual([]);
    expect(mapper.push(textDelta("still here"))).toEqual([{ type: "text", text: "still here" }]);
  });

  it("drops status and other unmapped events", () => {
    const mapper = new ClaudeStreamMapper();
    expect(
      mapper.push(JSON.stringify({ type: "system", subtype: "status", status: "requesting" })),
    ).toEqual([]);
    expect(mapper.push(JSON.stringify({ type: "rate_limit_event" }))).toEqual([]);
    expect(
      mapper.push(
        JSON.stringify({
          type: "stream_event",
          event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hm" } },
        }),
      ),
    ).toEqual([]);
  });

  it("maps board tool names and labels", () => {
    const mapper = new ClaudeStreamMapper();
    expect(mapper.push(assistantTool("Edit", { file_path: "src/a.ts" }, "e1"))).toEqual([
      {
        type: "tool_start",
        tool: "edit",
        args: { path: "src/a.ts" },
        label: "Editing src/a.ts",
        callId: "e1",
      },
    ]);
    expect(mapper.push(assistantTool("Glob", { pattern: "**/*.ts" }, "g1"))[0]).toMatchObject({
      tool: "find",
      label: "Finding **/*.ts",
    });
    expect(mapper.push(assistantTool("WebSearch", { query: "pi" }, "w1"))[0]).toMatchObject({
      tool: "web_search",
    });
    expect(mapper.push(assistantTool("Task", { prompt: "x" }, "k1"))[0]).toMatchObject({
      tool: "task",
    });
  });

  it("emits tool_output with the flattened text only for failed calls", () => {
    const mapper = new ClaudeStreamMapper();
    mapper.push(assistantTool("Bash", { command: "false" }, "b1"));
    expect(
      mapper.push(
        toolResult(
          "b1",
          [
            { type: "text", text: "nope" },
            { type: "text", text: "again" },
          ],
          true,
        ),
      ),
    ).toEqual([
      { type: "tool_output", tool: "bash", text: "nope\nagain", callId: "b1" },
      { type: "tool_end", tool: "bash", isError: true, callId: "b1" },
    ]);
  });

  it("clips long failed output to about 2000 characters", () => {
    const mapper = new ClaudeStreamMapper();
    mapper.push(assistantTool("Bash", { command: "x" }, "b2"));
    const [output] = mapper.push(toolResult("b2", "a".repeat(5000), true));
    expect(output).toMatchObject({ type: "tool_output" });
    const text = output?.type === "tool_output" ? output.text : "";
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text.endsWith("…")).toBe(true);
  });

  it("uses a generic tool name for a result with no matching call", () => {
    const mapper = new ClaudeStreamMapper();
    expect(mapper.push(toolResult("unknown", "ok", false))).toEqual([
      { type: "tool_end", tool: "tool", isError: false, callId: "unknown" },
    ]);
  });

  it("omits the usage event when the result carries no usage", () => {
    const mapper = new ClaudeStreamMapper();
    expect(
      mapper.push(JSON.stringify({ type: "result", subtype: "success", is_error: false })),
    ).toEqual([{ type: "settled" }]);
  });
});

describe("claudeEffort", () => {
  it.each([
    [undefined, undefined],
    ["off", "low"],
    ["minimal", "low"],
    ["low", "low"],
    ["medium", "medium"],
    ["high", "high"],
    ["xhigh", "xhigh"],
    ["max", "max"],
  ] as const)("maps %s to %s", (level, expected) => {
    expect(claudeEffort(level)).toBe(expected);
  });
});

describe("claudeToolNames", () => {
  it("maps board tools to Claude Code tools and de-duplicates them", () => {
    expect(
      claudeToolNames(["read", "bash", "edit", "write", "grep", "find", "ls", "read"]),
    ).toEqual(["Read", "Bash", "Edit", "Write", "Grep", "Glob"]);
  });

  it("drops unknown names and keeps order", () => {
    expect(claudeToolNames(["grep", "nope", "bash"])).toEqual(["Grep", "Bash"]);
    expect(claudeToolNames([])).toEqual([]);
  });
});

describe("claudeArgs", () => {
  it("builds the base argv with no session flags when not persisted", () => {
    expect(claudeArgs({ tools: ["Read"], persist: false })).toEqual([
      ...BASE_ARGS,
      "--tools",
      "Read",
      "--no-session-persistence",
    ]);
  });

  it("opens a new session with --session-id", () => {
    expect(claudeArgs({ tools: ["Read"], persist: true, sessionId: "s1" })).toEqual([
      ...BASE_ARGS,
      "--tools",
      "Read",
      "--session-id",
      "s1",
    ]);
  });

  it("enables native skill settings without disabling slash commands", () => {
    const args = claudeArgs({ tools: ["Read", "Skill"], nativeSkills: true, persist: false });
    expect(valueAfter(args, "--setting-sources")).toBe("user,project");
    expect(args).not.toContain("--disable-slash-commands");
    expect(JSON.parse(valueAfter(args, "--settings") ?? "{}")).toEqual({ disableAllHooks: true });
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--no-chrome");
    expect(valueAfter(args, "--tools")).toBe("Read,Skill");
  });

  it("resumes a session with --resume", () => {
    expect(claudeArgs({ tools: ["Read"], persist: true, sessionId: "s1", resume: true })).toEqual([
      ...BASE_ARGS,
      "--tools",
      "Read",
      "--resume",
      "s1",
    ]);
  });

  it("passes model, effort and system prompt flags in order", () => {
    expect(
      claudeArgs({
        model: "claude-haiku-5-5",
        thinking: "minimal",
        systemPrompt: "be brief",
        tools: ["Bash"],
        persist: false,
      }),
    ).toEqual([
      ...BASE_ARGS,
      "--model",
      "claude-haiku-5-5",
      "--effort",
      "low",
      "--append-system-prompt",
      "be brief",
      "--tools",
      "Bash",
      "--no-session-persistence",
    ]);
  });

  it("omits model and effort when they are empty", () => {
    const args = claudeArgs({ model: "", tools: [], persist: false });
    expect(args).not.toContain("--model");
    expect(args).not.toContain("--effort");
  });

  it("passes the comma-joined tools as one argument", () => {
    const args = claudeArgs({ tools: ["Read", "Bash", "Glob"], persist: false });
    const index = args.indexOf("--tools");
    expect(args[index + 1]).toBe("Read,Bash,Glob");
    expect(args.filter((arg) => arg === "--tools")).toHaveLength(1);
  });

  it("passes an empty-string argument for an empty tool list", () => {
    const args = claudeArgs({ tools: [], persist: true, sessionId: "s" });
    const index = args.indexOf("--tools");
    expect(index).toBeGreaterThan(-1);
    expect(args[index + 1]).toBe("");
  });

  it("never emits --bare", () => {
    const variants = [
      claudeArgs({ tools: [], persist: true, sessionId: "s" }),
      claudeArgs({ tools: ["Read"], persist: false }),
      claudeArgs({ tools: ["Read"], persist: true, sessionId: "s", resume: true, model: "m" }),
    ];
    for (const args of variants) {
      expect(args).not.toContain("--bare");
    }
  });
});

function valueAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

describe("userMessageLine", () => {
  it("writes one newline-terminated user turn", () => {
    const line = userMessageLine("hi");
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toEqual({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "hi" }] },
    });
  });

  it("puts image blocks before the text block", () => {
    const parsed = JSON.parse(
      userMessageLine("look", [{ mediaType: "image/png", data: "AAAA" }]),
    ) as { message: { content: unknown[] } };
    expect(parsed.message.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "text", text: "look" },
    ]);
  });
});
