#!/usr/bin/env node
// Stands in for `opencode run --format json`: one message per process.
// Lines follow the envelope OpenCode 2.x prints: {type, sessionID, part | error}.
import { appendFileSync } from "node:fs";

const capture = process.env.OPENCODE_FIXTURE_CAPTURE;
const mode = process.env.OPENCODE_FIXTURE_MODE ?? "normal";
const argv = process.argv.slice(2);
if (capture) {
  appendFileSync(
    capture,
    JSON.stringify({
      argv,
      token: process.env.ZELIO_TICKET_TOKEN ?? null,
      config: process.env.OPENCODE_CONFIG_CONTENT ?? null,
    }) + "\n",
  );
}

const index = argv.indexOf("--session");
const sessionID = index === -1 ? "" : argv[index + 1];
const write = (type, body) =>
  process.stdout.write(JSON.stringify({ type, timestamp: Date.now(), sessionID, ...body }) + "\n");

write("step_start", { part: { type: "step-start", sessionID } });
if (mode === "fail") {
  write("error", { error: { type: "provider.quota", message: "Insufficient Balance" } });
  process.exit(1);
}
const finishTurn = () => {
  write("tool_use", {
    part: {
      type: "tool",
      tool: "bash",
      callID: "call_1",
      state: { status: "completed", input: { command: "cat a.txt" }, output: "hello\n" },
    },
  });
  write("tool_use", {
    part: {
      type: "tool",
      tool: "read",
      callID: "call_2",
      state: { status: "error", input: { filePath: "missing.txt" }, error: "no such file" },
    },
  });
  write("text", { part: { type: "text", text: "done" } });
  write("step_finish", {
    part: {
      type: "step-finish",
      reason: "stop",
      cost: 0.0125,
      tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 0 } },
    },
  });
};

if (mode === "hang") {
  setInterval(() => undefined, 1_000);
} else if (mode === "slow") {
  setTimeout(finishTurn, 400);
} else {
  finishTurn();
}
