#!/usr/bin/env node
/**
 * A stand-in for `pi --mode rpc` whose provider refuses the turn: the
 * assistant message ends in an error with no text, and the process settles
 * and exits 0. That is the shape a dead balance or a rejected model takes —
 * the harness must surface the provider's own words, not "returned nothing".
 */
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin });
const out = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);

rl.on("line", (line) => {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return;
  }
  if (record.type !== "prompt") return;
  out({ type: "agent_start" });
  out({
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: '402: {"message":"Insufficient Balance (request_id: test)"}',
    },
  });
  out({ type: "agent_settled" });
});
