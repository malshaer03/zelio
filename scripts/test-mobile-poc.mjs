#!/usr/bin/env node
/**
 * Exercised from the zelio repo:
 *
 *   pnpm test:mobile-poc --repo /path/to/the/repo
 *   pnpm test:mobile-poc --repo /path/to/the/repo --create-ticket
 *
 * It assumes `pnpm --filter @zelio/api dev` is running and the local CLI is
 * already running in the target repo (default port 7400). Until a `zelio`
 * binary is installed, run it as `node <zelio>/dist/cli.js`. It prints the QR
 * from the pair command, then checks the page and the read-only mobile API
 * through the Mac relay. The phone token is never printed by the checks.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const args = process.argv.slice(2);

function flag(name, fallback) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
}

const repo = resolve(flag("--repo", process.cwd()));
const port = Number(flag("--port", "7400"));
const apiUrl = flag("--api-url", process.env.ZELIO_API_URL ?? "http://localhost:8787").replace(
  /\/+$/,
  "",
);
const createTicket = args.includes("--create-ticket");

function fail(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

const cli = join(repoRoot, "dist", "cli.js");
if (!existsSync(cli)) fail("Build the CLI first: pnpm run build:server");

if (!existsSync(join(repo, ".zelio", "board.json"))) {
  fail(`No board in ${repo}. Run the local CLI there once (node ${cli}).`);
}

const health = await fetch(`${apiUrl}/v1/health`).catch(() => null);
if (!health?.ok) {
  fail(`The API is not answering at ${apiUrl}. Start it with \`pnpm --filter @zelio/api dev\`.`);
}

const localHealth = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
if (!localHealth?.ok) {
  fail(
    `The local board is not answering on ${port}. Run \`node ${cli} --port ${port}\` in ${repo}.`,
  );
}

const pair = spawnSync(process.execPath, [cli, "pair", "--root", repo, "--api-url", apiUrl], {
  encoding: "utf8",
});
process.stdout.write(pair.stdout);
process.stderr.write(pair.stderr);
if (pair.status !== 0) process.exit(pair.status ?? 1);

const match = pair.stdout.match(/https?:\/\/\S+\/b\/[0-9a-f-]{36}#\S+/i);
if (!match) fail("Could not find the pairing URL in the pair command output.");

const url = new URL(match[0]);
const boardId = url.pathname.split("/").findLast(Boolean);
if (!boardId) fail("The pairing URL has no board id.");
const token = decodeURIComponent(url.hash.slice(1));
const api = url.origin;
const auth = { authorization: `Bearer ${token}`, accept: "application/json" };

if (createTicket) {
  const localToken = readFileSync(join(repo, ".zelio", "token"), "utf8").trim();
  const response = await fetch(`http://127.0.0.1:${port}/api/tickets`, {
    method: "POST",
    headers: { "x-zelio-token": localToken, "content-type": "application/json" },
    body: JSON.stringify({
      title: "Mobile POC test ticket",
      goal: "Created by pnpm test:mobile-poc.",
    }),
  });
  if (!response.ok) fail(`Could not create a test ticket (${response.status}).`);
  console.log("  created           a test ticket");
}

const page = await fetch(`${api}/b/${boardId}`);
console.log(`  phone page        ${page.status} ${page.headers.get("content-type")}`);
if (page.status !== 200) fail("The phone page did not load.");

const board = await fetch(`${api}/mobile/boards/${boardId}`, { headers: auth });
if (board.status === 503) {
  fail(
    "The Mac relay is not connected. Is the local CLI running in the repo with ZELIO_API_URL set?",
  );
}

const boardBody = await board.json().catch(() => null);
const tickets = Array.isArray(boardBody?.tickets) ? boardBody.tickets : null;
console.log(`  mobile board      ${board.status} ${tickets?.length ?? 0} ticket(s)`);
if (board.status !== 200 || !tickets) fail("The mobile board did not return tickets.");

const first = tickets[0];
if (first) {
  const ticket = await fetch(
    `${api}/mobile/boards/${boardId}/tickets/${encodeURIComponent(first.id)}`,
    { headers: auth },
  );
  const ticketBody = await ticket.json().catch(() => null);
  console.log(
    `  ticket ${first.id}  ${ticket.status} ${ticketBody?.comments?.length ?? 0} comment(s)`,
  );
  if (ticket.status !== 200) fail("The mobile ticket did not load.");
  if (ticketBody && "run" in ticketBody) {
    fail("The ticket response carried a run record; the mobile surface should not.");
  }
} else {
  console.log("  ticket            skipped (no tickets; pass --create-ticket to add one)");
}

const bad = await fetch(`${api}/mobile/boards/${boardId}`, {
  headers: { authorization: "Bearer not-a-token" },
});
console.log(`  bad token         ${bad.status}`);
if (bad.status !== 401) fail("A bad mobile token was not rejected.");

const other = await fetch(`${api}/mobile/boards/00000000-0000-4000-8000-000000000000`, {
  headers: auth,
});
console.log(`  other board       ${other.status}`);
if (other.status !== 401) fail("A token was accepted for a different board.");

console.log("\n  Mobile POC checks passed.\n");
