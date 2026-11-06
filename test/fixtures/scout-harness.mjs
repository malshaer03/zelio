#!/usr/bin/env node
/**
 * A stand-in for the scout's pi: one prompt in, one cited answer out.
 *
 * The scout protocol is small — a prompt command, text deltas, `agent_settled`,
 * then stdin closes — and this fixture pins it without a model. It also runs one
 * tool call so a test can see the count path is wired, not skipped.
 */
import { createInterface } from "node:readline";

const out = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const rl = createInterface({ input: process.stdin });

let answered = false;

rl.on("line", (line) => {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return;
  }
  if (record.type !== "prompt" || answered) return;
  answered = true;

  out({ type: "tool_execution_start", toolName: "read", args: { path: "src/file.ts" } });
  out({ type: "tool_execution_end", isError: false, result: "ok" });
  out({
    type: "message_update",
    assistantMessageEvent: {
      type: "text_delta",
      delta:
        "Status is written at src/db/db.ts:12.\n\nEvidence:\nsrc/db/db.ts:12 writes the ticket state.",
    },
  });
  out({ type: "agent_settled" });
});

rl.on("close", () => process.exit(0));

// A scout that is never closed must not outlive the test run.
setTimeout(() => process.exit(0), 5000).unref();
