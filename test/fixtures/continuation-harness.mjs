#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const mode = process.env.PI_CONTINUATION_MODE ?? "repeat";
const lines = createInterface({ input: process.stdin });
const emit = (record) => process.stdout.write(JSON.stringify(record) + "\n");
let prompts = 0;

lines.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type !== "prompt") return;
  prompts += 1;
  if (process.env.PI_CONTINUATION_CAPTURE) {
    appendFileSync(
      process.env.PI_CONTINUATION_CAPTURE,
      JSON.stringify({ ...message, pid: process.pid, cwd: process.cwd(), argv: process.argv }) +
        "\n",
    );
  }

  // PI_GATE_WRITES: files to write in the worktree on a given prompt number.
  for (const write of JSON.parse(process.env.PI_GATE_WRITES ?? "[]")) {
    if (write.prompt === prompts)
      writeFileSync(join(process.cwd(), write.path), write.content ?? "");
  }

  if (prompts > 1 && ["reject", "unacknowledged", "handled"].includes(mode)) {
    if (mode !== "unacknowledged") {
      emit({
        id: message.id,
        type: "response",
        success: mode === "handled",
        data: { disposition: "handled" },
      });
    }
    return;
  }
  emit({ id: message.id, type: "response", success: true, data: { disposition: "started" } });
  if (mode === "crash") process.exit(1);
  if (mode === "hold-first") {
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ready" } });
    return;
  }

  if (prompts === 1) {
    emit({ type: "tool_execution_start", toolName: "bash", args: { command: "pnpm check" } });
    emit({ type: "tool_execution_end", toolName: "bash", isError: false });
  }
  emit({
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: mode === "provider-error" ? "error" : mode === "aborted" ? "aborted" : "stop",
      usage: { input: 10, output: 2, cost: 0.01 },
    },
  });
  emit({
    type: "message_update",
    assistantMessageEvent: {
      type: "text_delta",
      delta: prompts > 1 ? "continuation-ready" : "partial work",
    },
  });
  if (mode !== "hold-continuation" || prompts === 1) emit({ type: "agent_settled" });
});

lines.on("close", () => process.exit(0));
