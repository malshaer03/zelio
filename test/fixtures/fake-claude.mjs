#!/usr/bin/env node
// Stands in for `claude -p --input-format stream-json --output-format stream-json`.
// Each stdin "user" line replays one turn of claude-session.jsonl.
import { readFileSync, appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const capture = process.env.CLAUDE_FIXTURE_CAPTURE;
const mode = process.env.CLAUDE_FIXTURE_MODE ?? "normal";
const argv = process.argv.slice(2);

const flagValue = (name) => {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
};
const sessionId = flagValue("--session-id") ?? flagValue("--resume") ?? randomUUID();

const fixture = readFileSync(
  fileURLToPath(new URL("./claude-session.jsonl", import.meta.url)),
  "utf8",
);
const lines = fixture
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => line.replaceAll("SESSION_ID", sessionId));
const isInit = (line) => line.includes('"subtype":"init"');
const initLine = lines.find(isInit) ?? "";
const turnLines = lines.filter((line) => !isInit(line));

const write = (line) => process.stdout.write(line + "\n");
const record = (entry) => {
  if (capture) appendFileSync(capture, JSON.stringify(entry) + "\n");
};

// Turn lines are shared, so the init line goes out once per process.
let initialised = false;
const initOnce = () => {
  if (initialised) return;
  initialised = true;
  write(initLine);
};

const errorResult = () =>
  JSON.stringify({
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    result: "boom",
    session_id: sessionId,
  });

const successResult = (text) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
    session_id: sessionId,
    stop_reason: "end_turn",
    total_cost_usd: 0.001,
    usage: {
      input_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 1,
    },
  });

// "interruptible": the FIRST turn starts a tool and then waits for a stream-json
// interrupt request, as the real CLI does. The process stays up afterwards and
// later turns replay normally.
let waiting = false;
let interruptibleUsed = false;

function runTurn() {
  if (mode === "hang") return;

  if (mode === "interruptible" && !interruptibleUsed) {
    interruptibleUsed = true;
    waiting = true;
    initOnce();
    write(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "toolu_wait", name: "Bash", input: { command: "sleep 40" } },
          ],
        },
        parent_tool_use_id: null,
        session_id: sessionId,
      }),
    );
    return;
  }

  // "trickle": a turn that keeps talking for a while, then finishes.
  if (mode === "trickle") {
    initOnce();
    let ticks = 0;
    const tick = setInterval(() => {
      ticks += 1;
      write(
        JSON.stringify({
          type: "stream_event",
          event: {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "." },
          },
          session_id: sessionId,
          parent_tool_use_id: null,
        }),
      );
      if (ticks < 5) return;
      clearInterval(tick);
      write(successResult("....."));
    }, 20);
    return;
  }

  if (mode.startsWith("text:")) {
    const words = mode.slice("text:".length);
    initOnce();
    write(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: words },
        },
        session_id: sessionId,
        parent_tool_use_id: null,
      }),
    );
    write(successResult(words));
    return;
  }

  initOnce();
  const lastResult = turnLines.map((line) => line.includes('"type":"result"')).lastIndexOf(true);
  turnLines.forEach((line, index) => {
    if (mode === "error" && index === lastResult) {
      write(errorResult());
    } else {
      write(line);
    }
  });
}

process.stdout.on("error", (error) => {
  // A consumer such as `head` may close the pipe early.
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

const stop = () => process.exit(0);
if (mode === "hang") {
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (capture) record({ argv });

const rl = createInterface({ input: process.stdin });
if (mode === "hang") initOnce();

rl.on("line", (line) => {
  if (capture) record({ stdin: line });
  if (mode === "hang") return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message?.type === "control_request" && message.request?.subtype === "interrupt") {
    if (!waiting) return;
    waiting = false;
    write(
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: message.request_id,
          response: { still_queued: [] },
        },
      }),
    );
    write(
      JSON.stringify({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        result: "",
        session_id: sessionId,
      }),
    );
    return;
  }
  if (message?.type === "user") {
    // After an interrupt the next user turn replies normally.
    runTurn();
  }
});
