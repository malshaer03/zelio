#!/usr/bin/env node
/**
 * A stand-in for `pi --mode rpc` that would read the whole repo if nobody
 * stopped it.
 *
 * The budget is a protocol, so it can only be tested against a process that
 * behaves like one: pi stays alive between commands, accepts a `steer` while a
 * turn is running, and ends the agent on `abort`. This fixture does exactly
 * those three things and nothing else.
 *
 * It reads the budget out of the prompt it was given — that is the only place
 * the number exists — and it ignores the steer when the budget is tiny, so the
 * abort-and-wrap-up path is reachable without a model that misbehaves.
 */
import { createInterface } from "node:readline";

const CARD = {
  title: "Add title search",
  goal: "Find a ticket by part of its title.",
  out_of_scope: "Searching comments.",
  acceptance: "Typing 'token' filters the board.",
  likely_files: ["src/web/App.tsx"],
  rationale: "You said finding a ticket is slow.",
  assumed: ["acceptance: assumed matching ignores case"],
  decided: [],
};

const out = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const rl = createInterface({ input: process.stdin });

let steered = false;
let aborted = false;

/** The block is prose-shaped on purpose: the parser keeps the last one. */
const block = (reply) => {
  out({
    type: "message_update",
    assistantMessageEvent: {
      type: "text_delta",
      delta: JSON.stringify({ reply, questions: [], cards: [CARD] }),
    },
  });
};

async function read(budget) {
  // Below three, the fixture plays a model that ignores the steer. That is the
  // only way to exercise "the request was not read, so stop the process".
  const stubborn = budget <= 2;

  for (let i = 0; i < 40; i++) {
    if (aborted) break;
    if (steered && !stubborn) break;

    out({ type: "tool_execution_start", toolName: "read", args: { path: `src/file-${i}.ts` } });
    out({ type: "tool_execution_end", toolName: "read", isError: false });
    // One call at a time, like a model: the steer has to be readable between
    // them, and a fixture that emits all forty at once would hide that.
    // oxlint-disable-next-line no-await-in-loop
    await sleep(25);
  }

  // aborted: pi ends the agent without a reply. That is what makes the server
  // send its wrap-up prompt instead of returning a card from nothing.
  if (!aborted) block(steered ? "steered" : "no-steer");
  out({ type: "agent_settled" });
}

rl.on("line", (line) => {
  const record = JSON.parse(line);

  if (record.type === "steer") {
    steered = true;
    return;
  }
  if (record.type === "abort") {
    aborted = true;
    return;
  }
  if (record.type !== "prompt") return;

  const prompt = String(record.message ?? "");
  if (process.argv.includes("--no-tools")) {
    out({
      type: "message_update",
      assistantMessageEvent: {
        type: "text_delta",
        delta: JSON.stringify({ reply: "", questions: [], cards: [] }),
      },
    });
    out({ type: "agent_settled" });
    return;
  }

  // The second prompt is the wrap-up, and the whole point of it is that it
  // arrives with the conversation still in the process.
  if (prompt.includes("hit its tool budget")) {
    block("wrapped-up");
    out({ type: "agent_settled" });
    return;
  }

  const match = /<budget tool-calls="(\d+)">/.exec(prompt);
  void read(match ? Number(match[1]) : 40);
});
