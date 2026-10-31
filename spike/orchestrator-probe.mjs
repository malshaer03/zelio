#!/usr/bin/env node
/**
 * THROWAWAY PROBE (M2). Not part of the product.
 *
 * Measures the only thing that decides whether M2 works: given a real request
 * against a real repo, does the orchestrator draft cards you would accept
 * without editing them? The modal is not worth building until this answers yes
 * most of the time.
 *
 * Usage: node spike/orchestrator-probe.mjs --repo <dir> --goal "..." [--model deepseek-flash]
 *
 * Runs after `pnpm build`, because it imports the prompt from dist.
 */

import { spawn } from "node:child_process";
import { resolve } from "node:path";

const { ORCHESTRATOR_PROMPT } = await import("../dist/orchestrator/prompt.js");

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const repo = resolve(arg("repo", process.cwd()));
const goal = arg("goal", "");
const PROVIDER = arg("provider", process.env.ZELIO_SPIKE_PROVIDER ?? "deepseek");
const MODEL = arg("model", process.env.ZELIO_SPIKE_MODEL ?? "deepseek-flash");
const TIMEOUT_MS = Number(arg("timeout", "240000"));

if (!goal) {
  console.error("missing --goal");
  process.exit(2);
}

// Read-only toolset: the orchestrator plans, it does not touch the repo.
const child = spawn(
  "pi",
  [
    "--mode",
    "rpc",
    "--no-session",
    "--no-mcp",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--tools",
    "read,grep,find,ls",
    "--provider",
    PROVIDER,
    "--model",
    MODEL,
    "--system-prompt",
    ORCHESTRATOR_PROMPT,
  ],
  { cwd: repo, stdio: ["pipe", "pipe", "pipe"] },
);

const started = Date.now();
let text = "";
let settled = false;
let stderr = "";
const tools = [];
let usage = null;

child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
  stderr += chunk;
  if (stderr.length > 4000) stderr = stderr.slice(-4000);
});

// Split on LF only; readline also splits on U+2028/U+2029 and corrupts JSON.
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
    return;
  }

  if (record.type === "tool_execution_start") {
    tools.push(record.toolName);
    return;
  }

  if (record.type === "message_update") {
    const event = record.assistantMessageEvent;
    if (event?.type === "text_delta") text += event.delta;
    return;
  }

  if (record.type === "message_end" && record.message?.usage) {
    usage = record.message.usage;
    return;
  }

  if (record.type === "agent_settled") {
    settled = true;
    child.stdin.end();
  }
}

child.stdin.write(JSON.stringify({ id: "plan-1", type: "prompt", message: goal }) + "\n");

const deadline = setTimeout(() => {
  console.error(`!! timeout after ${TIMEOUT_MS}ms`);
  child.kill("SIGKILL");
}, TIMEOUT_MS);

child.on("exit", (code) => {
  clearTimeout(deadline);
  finish(code);
});

function finish(code) {
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  console.log(`\n=== goal ===\n${goal}`);
  console.log(`\n=== repo ===\n${repo}`);
  console.log(
    `\n=== run ===\n${PROVIDER}/${MODEL} · ${seconds}s · ${tools.length} tool calls · settled=${settled} · exit=${code}`,
  );
  console.log(`tools: ${tools.join(" ")}`);
  if (usage) console.log(`usage: ${JSON.stringify(usage)}`);

  console.log(`\n=== prose ===\n${text.split("```json")[0].trim()}`);

  const raw = text.slice(text.indexOf("```json") + 7);
  const json = raw.slice(0, raw.indexOf("```")).trim();

  let plan;
  try {
    plan = JSON.parse(json);
  } catch {
    console.log(`\n=== PLAN: UNPARSEABLE ===\n${json.slice(0, 400)}`);
    if (stderr.trim()) console.log(`\n=== stderr ===\n${stderr.trim().slice(-600)}`);
    process.exit(1);
  }

  console.log(`\n=== questions (${plan.questions?.length ?? 0}) ===`);
  for (const question of plan.questions ?? []) console.log(`- ${question}`);

  console.log(`\n=== cards (${plan.cards?.length ?? 0}) ===`);
  for (const [index, card] of (plan.cards ?? []).entries()) {
    console.log(`\n[${index + 1}] ${card.title}`);
    console.log(`    goal:         ${card.goal}`);
    console.log(`    out_of_scope: ${card.out_of_scope}`);
    console.log(`    acceptance:   ${card.acceptance}`);
    console.log(`    likely_files: ${(card.likely_files ?? []).join(", ") || "(none)"}`);
    console.log(`    rationale:    ${card.rationale}`);
    console.log(`    assumed:      ${(card.assumed ?? []).join(", ") || "(none)"}`);
  }

  // Cheap structural audit: the plan should not be silently inventing.
  const missing = [];
  for (const [index, card] of (plan.cards ?? []).entries()) {
    for (const field of ["title", "goal", "out_of_scope", "acceptance", "rationale"]) {
      if (!card[field]?.trim?.()) missing.push(`card ${index + 1}: empty ${field}`);
    }
    if (!card.likely_files?.length) missing.push(`card ${index + 1}: no likely_files`);
  }
  if ((plan.cards?.length ?? 0) > 5) missing.push(`too many cards (${plan.cards.length} > 5)`);
  if (plan.questions?.length && plan.cards?.length) missing.push("asked and drafted at once");
  console.log(`\n=== audit ===\n${missing.length ? missing.join("\n") : "clean"}`);

  if (stderr.trim()) console.log(`\n=== stderr ===\n${stderr.trim().slice(-600)}`);
}
