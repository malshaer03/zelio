#!/usr/bin/env node
import { serve } from "@hono/node-server";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

import { ZelioDb } from "./db/db.js";
import { createApp } from "./server/app.js";
import { loadOrCreateToken } from "./server/auth.js";
import { seedDemoBoard } from "./server/demo.js";
import { ticketCommand } from "./ticket-cli.js";

const here = fileURLToPath(new URL(".", import.meta.url));

interface Options {
  root: string;
  port: number;
  open: boolean;
  demo: boolean;
  harness?: string;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { root: process.cwd(), port: 7400, open: true, demo: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-open") options.open = false;
    else if (arg === "--demo") options.demo = true;
    else if (arg === "--port") options.port = Number(argv[++i] ?? options.port);
    else if (arg === "--root") options.root = resolve(argv[++i] ?? options.root);
    else if (arg === "--harness") options.harness = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    }
  }
  return options;
}

function usage(): string {
  return [
    "zelio — supervise a crew of coding agents from a kanban board",
    "",
    "Usage: zelio [options]",
    "       zelio reset [--root <dir>] [--yes]",
    "",
    "  --port <n>     port for the local board (default 7400)",
    "  --root <dir>   repo the board belongs to (default: cwd)",
    "  --harness <cmd>  agent command to run (default: ZELIO_HARNESS or pi)",
    "  --demo         fill the board with sample tickets (dev only)",
    "  --no-open      don't try to open a browser",
    "",
    "zelio reset      delete every ticket, comment and orchestrator chat on this board",
    "  --yes          skip the confirmation prompt",
    "",
    'zelio ticket comment <id> --type <decision|blocker|done> --text "..."',
    "                 record a typed comment from inside an agent worktree",
  ].join("\n");
}

/**
 * Destructive, so it is terminal-only and it asks. Keeps `.zelio/token`, which
 * means an open tab survives instead of turning into a 401.
 */
async function resetCommand(argv: string[]): Promise<number> {
  let root = process.cwd();
  let yes = false;

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--yes" || argv[i] === "-y") yes = true;
    else if (argv[i] === "--root") root = resolve(argv[++i] ?? root);
  }

  const file = join(resolve(root), ".zelio", "zelio.db");
  if (!existsSync(file)) {
    console.log(`No board at ${file} — nothing to reset.`);
    return 0;
  }

  const db = new ZelioDb(file);
  try {
    const running = db.runningTickets();
    const { tickets, comments, messages } = db.stats();

    if (tickets === 0 && messages === 0) {
      console.log("Board is already empty.");
      return 0;
    }

    // A warning, not a block. Until M3 there is no process to check against, so
    // `in_progress` is a claim in the database rather than a fact. Once tickets
    // really run, this becomes a hard stop unless --force.
    if (running.length > 0) {
      console.log(`Warning: ${running.length} ticket(s) are marked queued or running:`);
      for (const ticket of running) console.log(`  ${ticket.id}  ${ticket.state}  ${ticket.title}`);
      console.log("If an agent is actually working on one, this throws its work away.\n");
    }

    if (!yes) {
      if (!process.stdin.isTTY) {
        console.log(
          `Would delete ${tickets} tickets, ${comments} comments and ${messages} messages. Re-run with --yes to confirm.`,
        );
        return 1;
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question(
        `Delete ${tickets} tickets, ${comments} comments and ${messages} messages? [y/N] `,
      );
      rl.close();
      if (!/^y(es)?$/i.test(answer.trim())) {
        console.log("Nothing deleted.");
        return 0;
      }
    }

    const removed = db.reset();
    console.log(
      `Deleted ${removed.tickets} tickets, ${removed.comments} comments and ${removed.messages} messages. Reload any open board.`,
    );
    return 0;
  } finally {
    db.close();
  }
}

/**
 * The agent's shell needs a `zelio` command. Put a shim beside the board state
 * and prepend it to PATH for ticket runs, rather than assuming the package is
 * globally installed on the machine.
 */
function ensureAgentBin(zelioDir: string): string {
  const dir = join(zelioDir, "bin");
  mkdirSync(dir, { recursive: true });
  const shim = join(dir, "zelio");
  writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${join(here, "cli.js")}" "$@"\n`, {
    mode: 0o755,
  });
  chmodSync(shim, 0o755);
  return dir;
}

function openBrowser(url: string): void {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  execFile(command, [url], () => {
    // No browser, no display, or a headless box: the printed URL is enough.
  });
}

const argv = process.argv.slice(2);
if (argv[0] === "ticket") {
  process.exitCode = await ticketCommand(argv.slice(1));
  process.exit(process.exitCode);
}
if (argv[0] === "reset") {
  process.exitCode = await resetCommand(argv.slice(1));
  process.exit(process.exitCode);
}

const options = parseArgs(argv);
const zelioDir = join(options.root, ".zelio");
const token = loadOrCreateToken(zelioDir);

mkdirSync(zelioDir, { recursive: true });
const agentPath = ensureAgentBin(zelioDir);
const db = new ZelioDb(join(zelioDir, "zelio.db"));
if (options.demo) seedDemoBoard(db);

const webRoot = join(here, "web");
const app = createApp({
  db,
  token,
  port: options.port,
  webRoot: existsSync(webRoot) ? webRoot : undefined,
  repoRoot: options.root,
  harness: options.harness,
  agentPath,
  // Warm the repo map while the person is still looking at the board, so the
  // first message does not pay for it.
  indexOnStart: true,
});

const url = `http://127.0.0.1:${options.port}/?t=${token}`;

serve({ fetch: app.fetch, port: options.port, hostname: "127.0.0.1" }, () => {
  console.log(`\n  Zelio board: ${url}`);
  console.log(`  Board is local to this machine. Close it with Ctrl+C.\n`);
  if (options.open) openBrowser(url);
});

const shutdown = () => {
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
