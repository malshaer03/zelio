#!/usr/bin/env node
/**
 * THROWAWAY SPIKE (M0). Not part of the product.
 *
 * Proves three things before any UI gets built:
 *   1. `pi --mode rpc` can be driven as a subprocess over JSONL.
 *   2. Its event stream is enough to render a live ticket timeline.
 *   3. A prompt produces a real diff we can hand to a reviewer.
 *
 * Usage: node spike/pi-rpc-smoke.mjs [--keep]
 */

import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEEP = process.argv.includes("--keep");
const PROVIDER = process.env.ZELIO_SPIKE_PROVIDER ?? "deepseek";
const MODEL = process.env.ZELIO_SPIKE_MODEL ?? "deepseek-flash";
const TIMEOUT_MS = 180_000;

const PROMPT = [
  "In this repository, add a `subtract(a, b)` function to src/math.js, right after `add`.",
  "Match the existing style exactly, including the export style.",
  "Do not create any other files. When the change is done, stop.",
].join("\n");

// ---------------------------------------------------------------- scratch repo

function sh(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

const repo = mkdtempSync(join(tmpdir(), "zelio-spike-"));
sh(repo, "init", "-q", "-b", "main");
sh(
  repo,
  "-c",
  "user.email=spike@zelio.local",
  "-c",
  "user.name=Spike",
  "commit",
  "-q",
  "--allow-empty",
  "-m",
  "init",
);
mkdirSync(join(repo, "src"));
writeFileSync(
  join(repo, "src", "math.js"),
  ["export function add(a, b) {", "  return a + b;", "}", ""].join("\n"),
  { flag: "w" },
);
sh(repo, "add", "-A");
sh(
  repo,
  "-c",
  "user.email=spike@zelio.local",
  "-c",
  "user.name=Spike",
  "commit",
  "-q",
  "-m",
  "add math",
);

console.log(`scratch repo: ${repo}`);
console.log(`provider/model: ${PROVIDER}/${MODEL}\n`);

// ---------------------------------------------------------------- drive pi

const child = spawn(
  "pi",
  ["--mode", "rpc", "--no-session", "--provider", PROVIDER, "--model", MODEL],
  { cwd: repo, stdio: ["pipe", "pipe", "pipe"] },
);

const eventCounts = new Map();
let text = "";
let settled = false;
let stderr = "";
let sawToolCall = false;

child.stderr.setEncoding("utf8");
child.stderr.on("data", (d) => {
  stderr += d;
  if (stderr.length > 4000) stderr = stderr.slice(-4000);
});

// Split on LF only. Never readline: it also splits on U+2028/U+2029.
let buffer = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl).replace(/\r$/, "");
    buffer = buffer.slice(nl + 1);
    if (line.trim()) handle(line);
  }
});

function handle(line) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    console.log(`  !! unparseable record: ${line.slice(0, 120)}`);
    return;
  }

  eventCounts.set(record.type, (eventCounts.get(record.type) ?? 0) + 1);

  if (record.type === "response") {
    const ok = record.success ? "ok" : `FAIL ${record.error ?? ""}`;
    console.log(
      `[response] ${record.command} ${ok} ${JSON.stringify(record.data ?? {}).slice(0, 120)}`,
    );
    return;
  }

  if (record.type === "tool_execution_start") {
    sawToolCall = true;
    console.log(`[tool] ${record.toolName} ${JSON.stringify(record.args).slice(0, 120)}`);
    return;
  }

  if (record.type === "tool_execution_end") {
    const state = record.isError ? "error" : "done";
    console.log(`[tool] ${record.toolName} ${state} ${record.durationMs ?? "?"}ms`);
    return;
  }

  if (record.type === "message_update") {
    const ev = record.assistantMessageEvent;
    if (ev?.type === "text_delta") text += ev.delta;
    return;
  }

  if (record.type === "agent_end") {
    console.log(
      `[turn] agent_end willRetry=${record.willRetry} messages=${record.messages?.length ?? 0}`,
    );
    return;
  }

  if (record.type === "agent_settled") {
    settled = true;
    console.log(`[turn] agent_settled aborted=${record.aborted}`);
    // Documented shutdown: closing stdin asks pi to dispose and exit.
    child.stdin.end();
    return;
  }

  console.log(`[event] ${record.type}`);
}

const command = { id: "prompt-1", type: "prompt", message: PROMPT };
child.stdin.write(JSON.stringify(command) + "\n");

const deadline = setTimeout(() => {
  console.log(`\n!! timeout after ${TIMEOUT_MS}ms — killing child`);
  child.kill("SIGKILL");
}, TIMEOUT_MS);

child.on("exit", (code, signal) => {
  clearTimeout(deadline);
  finish(code, signal);
});

function finish(code, signal) {
  console.log(
    `\n--- exit: code=${code} signal=${signal} settled=${settled} toolCalls=${sawToolCall} ---`,
  );

  console.log("\n--- assistant text ---");
  console.log(text.trim() || "(none)");

  console.log("\n--- event types seen ---");
  for (const [type, n] of [...eventCounts].toSorted((a, b) => b[1] - a[1])) {
    console.log(`  ${String(n).padStart(4)}  ${type}`);
  }

  console.log("\n--- git status ---");
  console.log(sh(repo, "status", "--porcelain") || "(clean)");

  console.log("\n--- git diff ---");
  console.log(sh(repo, "diff") || "(no diff)");

  const produced = readFileSync(join(repo, "src", "math.js"), "utf8");
  console.log("\n--- src/math.js ---");
  console.log(produced);

  if (stderr.trim()) {
    console.log("\n--- stderr (tail) ---");
    console.log(stderr.trim().slice(-800));
  }

  const okDiff = sh(repo, "status", "--porcelain").length > 0;
  console.log(
    `\nRESULT: ${settled && okDiff ? "PASS" : "FAIL"} (settled=${settled}, diff=${okDiff})`,
  );

  if (!KEEP) rmSync(repo, { recursive: true, force: true });
  else console.log(`\nkept: ${repo}`);
}
