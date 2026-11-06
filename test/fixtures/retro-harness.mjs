#!/usr/bin/env node
/**
 * Stand-in for the manager pass: one prompt in, one JSON proposal out.
 *
 * The real manager runs with no tools and reads only the packet. This fixture
 * pins the protocol around that: a text delta carrying the fenced answer, then
 * `agent_settled`, then exit when stdin closes.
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

  out({
    type: "message_update",
    assistantMessageEvent: {
      type: "text_delta",
      delta: [
        "```json",
        JSON.stringify({
          notes: "Run pnpm fmt once before pnpm lint, not one file at a time.",
          evidence: ["oxfmt --check failed twice"],
        }),
        "```",
      ].join("\n"),
    },
  });
  out({ type: "agent_settled" });
});

rl.on("close", () => process.exit(0));
setTimeout(() => process.exit(0), 5000).unref();
