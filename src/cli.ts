#!/usr/bin/env node
import { serve } from "@hono/node-server";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ZelioDb } from "./db/db.js";
import { createApp } from "./server/app.js";
import { loadOrCreateToken } from "./server/auth.js";
import { seedDemoBoard } from "./server/demo.js";

const here = fileURLToPath(new URL(".", import.meta.url));

interface Options {
  root: string;
  port: number;
  open: boolean;
  demo: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { root: process.cwd(), port: 7400, open: true, demo: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-open") options.open = false;
    else if (arg === "--demo") options.demo = true;
    else if (arg === "--port") options.port = Number(argv[++i] ?? options.port);
    else if (arg === "--root") options.root = resolve(argv[++i] ?? options.root);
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
    "",
    "  --port <n>     port for the local board (default 7400)",
    "  --root <dir>   repo the board belongs to (default: cwd)",
    "  --demo         fill the board with sample tickets (dev only)",
    "  --no-open      don't try to open a browser",
  ].join("\n");
}

function openBrowser(url: string): void {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  execFile(command, [url], () => {
    // No browser, no display, or a headless box: the printed URL is enough.
  });
}

const options = parseArgs(process.argv.slice(2));
const zelioDir = join(options.root, ".zelio");
const token = loadOrCreateToken(zelioDir);

mkdirSync(zelioDir, { recursive: true });
const db = new ZelioDb(join(zelioDir, "zelio.db"));
if (options.demo) seedDemoBoard(db);

const webRoot = join(here, "web");
const app = createApp({
  db,
  token,
  port: options.port,
  webRoot: existsSync(webRoot) ? webRoot : undefined,
  repoRoot: options.root,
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
