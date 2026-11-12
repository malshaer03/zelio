#!/usr/bin/env node
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";

const mode = process.env.CODEX_FIXTURE_MODE ?? "normal";
if (process.env.CODEX_FIXTURE_PIDFILE) {
  appendFileSync(process.env.CODEX_FIXTURE_PIDFILE, String(process.pid));
}
const rl = createInterface({ input: process.stdin });
let nextTurn = 0;
let active = null;

const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const notify = (method, params) => send({ method, params });

function turnCompleted(threadId, turnId, status = "completed") {
  notify("turn/completed", {
    threadId,
    turn: {
      id: turnId,
      items: [],
      status,
      error: status === "failed" ? { message: "fixture failed" } : null,
    },
  });
}

function emitTurn(threadId, turnId) {
  if (mode === "retry-error" || mode === "fatal-error") {
    notify("error", {
      threadId,
      turnId,
      error: { message: "fixture error" },
      willRetry: mode === "retry-error",
    });
    if (mode === "fatal-error") return;
  }
  const count = Number(process.env.CODEX_FIXTURE_TOOLS ?? "1");
  for (let index = 1; index <= count; index += 1) {
    notify("item/started", {
      threadId,
      turnId,
      item: {
        id: "item-" + index,
        type: "commandExecution",
        command: "ls " + index,
        status: "in_progress",
      },
    });
    notify("item/completed", {
      threadId,
      turnId,
      completedAtMs: 1,
      item: {
        id: "item-" + index,
        type: "commandExecution",
        command: "ls " + index,
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "README.md",
      },
    });
  }

  const planner = mode === "planner" || (mode === "wrapup" && active?.turn > 1);
  if (planner) {
    const plan =
      "Drafted.\n\n\u0060\u0060\u0060json\n" +
      JSON.stringify({ reply: "Drafted.", questions: [], cards: [] }) +
      "\n\u0060\u0060\u0060\n";
    notify("item/agentMessage/delta", {
      threadId,
      turnId,
      itemId: "message-1",
      delta: plan,
    });
  } else {
    notify("item/agentMessage/delta", {
      threadId,
      turnId,
      itemId: "message-1",
      delta: "working",
    });
  }
  notify("thread/tokenUsage/updated", {
    threadId,
    turnId,
    tokenUsage: {
      last: {
        inputTokens: 10,
        cachedInputTokens: 5,
        cacheWriteInputTokens: 2,
        outputTokens: 3,
        reasoningOutputTokens: 0,
        totalTokens: 20,
      },
      // The thread's total grows with each turn, as Codex's does.
      total: {
        inputTokens: 10 * (active?.turn ?? 1),
        cachedInputTokens: 5 * (active?.turn ?? 1),
        cacheWriteInputTokens: 2 * (active?.turn ?? 1),
        outputTokens: 3 * (active?.turn ?? 1),
        reasoningOutputTokens: 0,
        totalTokens: 20 * (active?.turn ?? 1),
      },
    },
  });
  if (mode === "wrapup" && active?.turn === 1) return;
  turnCompleted(threadId, turnId, mode === "fail" ? "failed" : "completed");
}

rl.on("line", (line) => {
  if (process.env.CODEX_FIXTURE_CAPTURE) {
    appendFileSync(process.env.CODEX_FIXTURE_CAPTURE, line + "\n");
  }
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }

  if (message.method === "initialize") {
    send({
      id: message.id,
      result: { userAgent: "fixture", platformFamily: "unix", platformOs: "macos" },
    });
    return;
  }

  if (message.method === "initialized") return;

  if (message.method === "model/list") {
    send({
      id: message.id,
      result: {
        data: [{ id: "gpt-6-astra", model: "gpt-6-astra", displayName: "GPT-6 Astra" }],
        nextCursor: null,
      },
    });
    return;
  }

  if (message.method === "thread/start" || message.method === "thread/resume") {
    if (message.method === "thread/start" && process.env.CODEX_FIXTURE_REQUIRE_RESUME === "1") {
      send({ id: message.id, error: { code: -1, message: "resume required" } });
      return;
    }
    const threadId = message.method === "thread/resume" ? message.params.threadId : "thr_test";
    send({ id: message.id, result: { thread: { id: threadId } } });
    return;
  }

  if (message.method === "turn/start") {
    const threadId = message.params.threadId;
    const turnId = "turn-" + ++nextTurn;
    active = { threadId, turnId, turn: nextTurn };
    send({ id: message.id, result: { turn: { id: turnId, status: "inProgress" } } });
    setTimeout(
      () => emitTurn(threadId, turnId),
      mode === "steering" || mode === "steer-reject" ? 300 : 0,
    );
    return;
  }

  if (message.method === "turn/steer" || message.method === "turn/interrupt") {
    if (message.method === "turn/steer" && mode === "steer-reject") {
      send({ id: message.id, error: { code: -1, message: "wrong turn" } });
      return;
    }
    if (message.id !== undefined) send({ id: message.id, result: {} });
    if (message.method === "turn/interrupt") {
      const threadId = message.params.threadId;
      const turnId = message.params.turnId;
      if (mode === "wrapup" && active?.turn === 1) {
        active = null;
        setTimeout(() => turnCompleted(threadId, turnId, "interrupted"), 0);
      }
    }
    return;
  }

  if (message.id !== undefined) send({ id: message.id, result: {} });
});

if (process.env.CODEX_FIXTURE_HANG_ON_CLOSE) {
  rl.on("close", () => setInterval(() => {}, 1_000));
}

rl.on("close", () => process.exit(0));
