#!/usr/bin/env node
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";

const mode = process.env.PI_STEER_FIXTURE_MODE ?? "accept";
const rl = createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");

rl.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.type === "prompt") {
    if (mode === "settled") send({ type: "agent_settled" });
    else
      send({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "ready" },
      });
    return;
  }
  if (message.type !== "steer") return;
  if (process.env.PI_STEER_CAPTURE)
    appendFileSync(process.env.PI_STEER_CAPTURE, JSON.stringify(message) + "\n");
  if (mode === "timeout") return;
  if (mode === "exit") {
    process.exit(0);
    return;
  }
  send({ id: message.id, type: "response", success: mode === "accept" });
});

rl.on("close", () => process.exit(0));
