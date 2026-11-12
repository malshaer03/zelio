#!/usr/bin/env node
/**
 * A stand-in for `pi --mode rpc`, used to exercise the real harness path.
 *
 * Injected planners cover the planning rules; this covers what only the
 * subprocess can: that the door reaches the prompt, and that a turn's cost is
 * counted from what the process actually did. It answers in the plan's `reply`
 * which prompt it was given, because that is the only channel the plan parser
 * keeps.
 */
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin });

const out = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);

rl.on("line", (line) => {
  const record = JSON.parse(line);
  const prompt = String(record.message ?? "");

  // pi receives the system prompt as an argv value, so the fixture can report
  // which doctrine it was actually given — not which one a test assumed.
  const at = process.argv.indexOf("--system-prompt");
  const system = at >= 0 ? String(process.argv[at + 1] ?? "") : "";
  const doctrine = system.includes("new-task dialog") ? "NEW_TASK_PROMPT" : "ORCHESTRATOR_PROMPT";
  const door = prompt.includes("<new-task>") ? "new-task-block" : "no-block";
  // Whether the turn was told which developer run its cards start.
  const run = prompt.includes("<developer-run>") ? "|developer-run" : "";

  // Two tool calls, the second of them a failure: the count and the error count
  // must both come from the process, not from an assumption about it. The
  // intake is spawned with `--no-tools` and refuses any call, so it gets none.
  if (!process.argv.includes("--no-tools")) {
    out({ type: "tool_execution_start", toolName: "read", args: { path: "README.md" } });
    out({ type: "tool_execution_end", toolName: "read", isError: false });
    out({ type: "tool_execution_start", toolName: "grep", args: { pattern: "nothing" } });
    out({ type: "tool_execution_end", toolName: "grep", isError: true });
  }

  out({
    type: "message_update",
    assistantMessageEvent: {
      type: "text_delta",
      delta: JSON.stringify({ reply: `${doctrine}|${door}${run}`, questions: [], cards: [] }),
    },
  });
  out({ type: "agent_settled" });
  rl.close();
});
