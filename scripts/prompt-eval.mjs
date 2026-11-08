#!/usr/bin/env node
/**
 * Run the planner over the eval briefs and write the cards it produced.
 *
 * This is deliberately not a vitest test: it calls a live harness, costs
 * tokens, and needs a human to score the result. The test suite pins the
 * contract; this script measures the product.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);

function option(name, fallback = "") {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const repo = resolve(option("repo", process.cwd()));
const out = resolve(option("out", join(repo, "eval", "results", `${Date.now()}.json`)));
const only = option("only");
const limit = Number(option("limit", "0")) || 0;
const mode = option("mode", "new-task") === "panel" ? "panel" : "new-task";

const fixtures = join(repo, "eval", "tickets.json");
const runtime = join(repo, "dist", "orchestrator", "runtime.js");
if (!existsSync(fixtures)) {
  console.error(`no eval fixtures at ${fixtures}`);
  process.exit(1);
}
if (!existsSync(runtime)) {
  console.error(`no built planner at ${runtime}; run pnpm build:server first`);
  process.exit(1);
}

const { runOrchestrator } = await import(pathToFileURL(runtime).href);
const tickets = JSON.parse(readFileSync(fixtures, "utf8"));
const selected = tickets
  .filter((ticket) => !only || ticket.id === only)
  .slice(0, limit > 0 ? limit : undefined);

if (selected.length === 0) {
  console.error(`no tickets matched${only ? ` --only ${only}` : ""}`);
  process.exit(1);
}

const results = [];
const writeResults = () => {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    `${JSON.stringify({ version: 1, repo, mode, ranAt: new Date().toISOString(), results }, null, 2)}\n`,
  );
};

process.stderr.write(`running ${selected.length} brief(s) from ${repo}\n`);
for (const [index, ticket] of selected.entries()) {
  const started = Date.now();
  process.stderr.write(`[${index + 1}/${selected.length}] ${ticket.id}: `);
  try {
    // Sequential on purpose: one model call at a time keeps the log readable
    // and stops a rate-limit failure from poisoning every brief at once.
    // eslint-disable-next-line no-await-in-loop
    const plan = await runOrchestrator({
      repoRoot: repo,
      messages: [{ role: "user", content: ticket.brief }],
      brief: "",
      plan: null,
      board: [],
      workflow: null,
      mode,
    });
    results.push({
      id: ticket.id,
      brief: ticket.brief,
      reply: plan.reply,
      questions: plan.questions,
      cards: plan.cards,
      durationMs: Date.now() - started,
    });
    process.stderr.write(`${plan.cards.length} card(s)\n`);
  } catch (error) {
    results.push({
      id: ticket.id,
      brief: ticket.brief,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    });
    process.stderr.write(`failed: ${error instanceof Error ? error.message : error}\n`);
  }
  // Write after every brief: a long run should not lose the first nine
  // because the tenth timed out or the person stopped it.
  writeResults();
}

const cards = results.reduce((total, result) => total + (result.cards?.length ?? 0), 0);
const failures = results.filter((result) => result.error).length;
console.log(`${results.length} brief(s), ${cards} card(s), ${failures} failure(s) -> ${out}`);
if (failures > 0) process.exitCode = 1;
