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
  // An in-session steer is recorded beside the prompts, so a test can count it.
  if (message.type === "steer") {
    if (process.env.PI_CONTINUATION_CAPTURE) {
      appendFileSync(
        process.env.PI_CONTINUATION_CAPTURE,
        JSON.stringify({ ...message, pid: process.pid, cwd: process.cwd(), argv: process.argv }) +
          "\n",
      );
    }
    emit({ id: message.id, type: "response", success: true, data: {} });
    return;
  }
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
  // A turn that keeps talking for a while, then settles.
  if (mode === "trickle") {
    let ticks = 0;
    const tick = setInterval(() => {
      ticks += 1;
      emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "." } });
      if (ticks < 5) return;
      clearInterval(tick);
      emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
      emit({ type: "agent_settled" });
    }, 20);
    return;
  }
  // Six tool calls, the same one or six different ones, then the turn stays open.
  if (mode === "repeat-tool" || mode === "varied-tool") {
    for (let index = 0; index < 6; index += 1) {
      const args = { path: mode === "repeat-tool" ? "state.txt" : `file-${index}.txt` };
      emit({ type: "tool_execution_start", toolName: "read", args });
      emit({ type: "tool_execution_end", toolName: "read", isError: false });
    }
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "held" } });
    return;
  }

  const command = process.env.PI_GATE_VERIFY_COMMAND ?? "pnpm check";
  // PI_GATE_SELF_VERIFY: "pass" (default) and "fail" run the checks on every
  // prompt, "first" only on the first prompt, "none" never. "piped-pass" and
  // "piped-fail" run the Verify command through `| tail`, which always exits 0,
  // and print a vitest summary that says how the tests really went.
  const selfVerify = process.env.PI_GATE_SELF_VERIFY ?? "pass";
  if (selfVerify === "piped-pass" || selfVerify === "piped-fail") {
    const summary =
      selfVerify === "piped-pass"
        ? " Test Files  1 passed (1)\n      Tests  4 passed (4)\n"
        : " Test Files  1 failed (1)\n      Tests  1 failed | 3 passed (4)\n";
    for (const verificationCommand of [`${command} 2>&1 | tail -15`, "pnpm check"]) {
      emit({
        type: "tool_execution_start",
        toolName: "bash",
        args: { command: verificationCommand },
      });
      emit({
        type: "tool_execution_end",
        toolName: "bash",
        isError: false,
        ...(verificationCommand === "pnpm check"
          ? {}
          : { result: { content: [{ type: "text", text: summary }] } }),
      });
    }
  }
  if (
    selfVerify !== "none" &&
    !selfVerify.startsWith("piped-") &&
    (selfVerify !== "first" || prompts === 1)
  ) {
    const commands = [...new Set([command, "pnpm check"])];
    for (const verificationCommand of commands) {
      emit({
        type: "tool_execution_start",
        toolName: "bash",
        args: { command: verificationCommand },
      });
      emit({
        type: "tool_execution_end",
        toolName: "bash",
        isError: selfVerify === "fail",
      });
    }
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
