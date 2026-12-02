import { serve } from "@hono/node-server";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

import { createBoardPresence } from "./cloud/board.js";
import { createAccountSource } from "./cloud/account.js";
import { checkStoredLogin, loginCommand, logoutCommand, whoamiCommand } from "./cloud/command.js";
import { pairCommand } from "./cloud/pair.js";
import { watchPushNudges } from "./cloud/push-nudge.js";
import { createBoardRelay } from "./cloud/relay.js";
import { readHead } from "./repo/index.js";
import {
  defaultRegistryFile,
  liveBoardFor,
  registerBoard,
  unregisterBoard,
} from "./repo/linked-boards.js";
import { reviewRunWithManager } from "./run/retro.js";
import { ZelioDb } from "./db/db.js";
import { newTaskTurns, summariseTurns } from "./metrics.js";
import { createApp } from "./server/app.js";
import { loadOrCreateToken } from "./server/auth.js";
import { choosePort, PORT_ATTEMPTS } from "./server/port.js";
import { seedDemoBoard } from "./server/demo.js";
import { createKeepAwake } from "./run/keep-awake.js";
import { parseThinkingLevel, THINKING_LEVELS, type ThinkingLevel } from "./run/thinking.js";
import { chooseBoardRoot } from "./setup/board-root.js";
import { ticketCommand } from "./ticket-cli.js";
import { readPackageVersion } from "./version.js";
import { fileSetupStore } from "./setup/config.js";
import { runSetup } from "./setup/run.js";

const here = fileURLToPath(new URL(".", import.meta.url));

interface Options {
  root: string;
  /** --root was given: that folder is used as is, without the repo picker. */
  rootExplicit: boolean;
  port: number;
  /** --port was given: a taken port is an error, not a reason to move. */
  portExplicit: boolean;
  open: boolean;
  demo: boolean;
  keepAwake: boolean;
  harness?: string;
  plannerThinking?: ThinkingLevel;
  /** Tool calls a planning turn may make. Absent means the runtime's default. */
  plannerBudget?: number;
}

function thinkingLevel(flag: string, value: string | undefined): ThinkingLevel {
  const level = parseThinkingLevel(value);
  if (!level) {
    console.error(`${flag} must be one of ${THINKING_LEVELS.join(", ")}`);
    process.exit(1);
  }
  return level;
}

function toolBudget(flag: string, value: string | undefined): number {
  const budget = Number(value);
  if (!Number.isInteger(budget) || budget < 0) {
    console.error(`${flag} must be a whole number of tool calls (0 turns it off)`);
    process.exit(1);
  }
  return budget;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    root: process.cwd(),
    rootExplicit: false,
    port: 7400,
    portExplicit: false,
    open: true,
    demo: false,
    keepAwake: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-open") options.open = false;
    else if (arg === "--demo") options.demo = true;
    else if (arg === "--keep-awake") options.keepAwake = true;
    else if (arg === "--port") {
      options.port = Number(argv[++i] ?? options.port);
      options.portExplicit = true;
    } else if (arg === "--root") {
      options.root = resolve(argv[++i] ?? options.root);
      options.rootExplicit = true;
    } else if (arg === "--harness") options.harness = argv[++i];
    else if (arg === "--planner-thinking") options.plannerThinking = thinkingLevel(arg, argv[++i]);
    else if (arg === "--planner-budget") options.plannerBudget = toolBudget(arg, argv[++i]);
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
    "       zelio setup [--root <dir>]",
    "       zelio reset [--root <dir>] [--yes]",
    "       zelio metrics [--root <dir>] [--limit <n>] [--json]",
    "       zelio login [--issuer <url>] [--client-id <id>] [--resource <url>] [--api-url <url>] [--no-open]",
    "       zelio pair [--root <dir>] [--api-url <url>]",
    "       zelio whoami",
    "       zelio logout",
    "",
    "  --port <n>     port for the local board (default 7400, else the next free one)",
    "  --root <dir>   repo the board belongs to (default: the repo you are in;",
    "                 outside one, a folder picker asks)",
    "  --harness <cmd>  agent command to run: pi, codex or claude (default: ZELIO_HARNESS or pi)",
    "  --planner-thinking <level>  planner thinking (default: high)",
    "  --planner-budget <n>  tool calls a planning turn may make (panel 10, new task 30; 0 off)",
    "  --demo         fill the board with sample tickets (dev only)",
    "  --keep-awake   keep the Mac awake while runs are live (macOS; closing the lid still",
    "                 sleeps the machine)",
    "  --no-open      don't try to open a browser",
    "  --version, -v  print the version and exit",
    "",
    "  The board opens only after a login: a first run signs you in, then starts it.",
    "",
    "zelio setup      choose the harness for this machine",
    "",
    "zelio reset      delete every ticket, comment and orchestrator chat on this board",
    "  --yes          skip the confirmation prompt",
    "",
    "zelio metrics    what recent planner turns cost, and how many tools they ran",
    "  --limit <n>    how many turns to read (default 200)",
    "  --json         print the numbers, not a table",
    "",
    "zelio login      sign in with the browser and store credentials for sync",
    "  Discovers issuer and client id from <api-url>/v1/config unless you set them.",
    "  --issuer <url>   Auth URL of your Neon branch (default: ZELIO_AUTH_ISSUER, else discovered)",
    "  --client-id <id> OAuth client id (default: ZELIO_CLIENT_ID, else discovered)",
    "  --resource <url> API audience (default: the discovered resource)",
    "  --api-url <url>  API base (default: the remembered API, else the production API)",
    "  --no-open        print the URL instead of opening a browser",
    "  ZELIO_CONFIG_DIR keeps a separate login (dev/prod); the default is the",
    "  platform config directory: XDG on Linux, Application Support on macOS, APPDATA on Windows.",
    "",
    "zelio pair       print a QR that opens this board on a phone",
    "  --api-url <url>  API base for the link (default: ZELIO_API_URL)",
    "",
    "zelio whoami     show the signed-in account",
    "zelio logout     delete stored credentials",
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

const line = (label: string, value: string) => console.log(`  ${label.padEnd(22)}${value}`);

/**
 * Read-only, so it needs no confirmation and no server: the log is in the same
 * database the board uses. It prints p50 and p90 rather than a mean, because one
 * turn that hit a cold map should not be described as "the average turn".
 */
async function metricsCommand(argv: string[]): Promise<number> {
  let root = process.cwd();
  let limit = 200;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") json = true;
    else if (argv[i] === "--root") root = resolve(argv[++i] ?? root);
    else if (argv[i] === "--limit") limit = Number(argv[++i] ?? limit);
  }

  const file = join(resolve(root), ".zelio", "zelio.db");
  if (!existsSync(file)) {
    console.log(`No board at ${file} — nothing has been planned here yet.`);
    return 0;
  }

  const db = new ZelioDb(file);
  try {
    const turns = db.listPlannerTurns(Number.isFinite(limit) ? limit : 200);
    if (json) {
      console.log(JSON.stringify({ all: summariseTurns(turns), turns }, null, 2));
      return 0;
    }
    if (turns.length === 0) {
      console.log("No planner turns yet.");
      return 0;
    }

    const all = summariseTurns(turns);
    console.log(`\n  ${turns.length} planner turn${turns.length === 1 ? "" : "s"}\n`);
    line("time to plan (p50)", `${(all.p50Ms / 1000).toFixed(1)}s`);
    line("time to plan (p90)", `${(all.p90Ms / 1000).toFixed(1)}s`);
    line(
      "first event (p50)",
      all.p50FirstEventMs === null ? "—" : `${(all.p50FirstEventMs / 1000).toFixed(2)}s`,
    );
    line("tool calls (avg)", String(all.avgToolCalls));
    line("waiting on the map", `${all.avgIndexMs}ms`);
    // A ceiling nothing ever reaches is a ceiling that is not doing anything.
    if (all.capped > 0) line("turns cut short (budget or clock)", String(all.capped));
    if (all.failed > 0) line("turns that failed", String(all.failed));

    // The wizard's door is the one people complain about, so it gets its own line.
    const wizard = summariseTurns(newTaskTurns(turns));
    if (wizard.count > 0) {
      console.log("");
      line(
        "new-task turns",
        `${wizard.count} · p50 ${(wizard.p50Ms / 1000).toFixed(1)}s · ${wizard.avgToolCalls} tools`,
      );
    }

    console.log("\n  recent");
    for (const turn of turns.slice(0, 10)) {
      const when = new Date(turn.started_at).toISOString().slice(11, 19);
      const outcome = turn.ok ? `${turn.cards} card${turn.cards === 1 ? "" : "s"}` : "failed";
      const tools = `${turn.tool_calls} tool${turn.tool_calls === 1 ? "" : "s"}${turn.capped ? ` (${turn.capped})` : ""}`;
      console.log(
        `  ${when}  ${turn.kind}/${turn.mode ?? "chat"}  ${(turn.duration_ms / 1000).toFixed(1).padStart(6)}s  ${tools.padEnd(9)} ${outcome}`,
      );
    }
    console.log("");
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

/** True when anything answers HTTP on this local port; a 401 still means a board is there. */
async function boardAnswers(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/api/version`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

function openBrowser(url: string): void {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  execFile(command, [url], () => {
    // No browser, no display, or a headless box: the printed URL is enough.
  });
}

function setupRoot(argv: string[]): string {
  let root = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root") root = resolve(argv[++i] ?? root);
  }
  return root;
}

const argv = process.argv.slice(2);
if (argv[0] === "--version" || argv[0] === "-v") {
  console.log(readPackageVersion(here));
  process.exit(0);
}
if (argv[0] === "setup") {
  try {
    await runSetup({ root: setupRoot(argv.slice(1)), demo: false, force: true });
    console.log("\n  Setup saved. Run zelio.\n");
  } catch (error) {
    console.error(`\n  ${error instanceof Error ? error.message : "setup failed"}\n`);
    process.exit(1);
  }
  process.exit(0);
}
if (argv[0] === "ticket") {
  process.exitCode = await ticketCommand(argv.slice(1));
  process.exit(process.exitCode);
}
if (argv[0] === "reset") {
  process.exitCode = await resetCommand(argv.slice(1));
  process.exit(process.exitCode);
}
if (argv[0] === "metrics") {
  process.exitCode = await metricsCommand(argv.slice(1));
  process.exit(process.exitCode);
}
if (argv[0] === "login") {
  process.exitCode = await loginCommand(argv.slice(1), { openBrowser });
  process.exit(process.exitCode);
}
if (argv[0] === "pair") {
  process.exitCode = await pairCommand(argv.slice(1));
  process.exit(process.exitCode);
}
if (argv[0] === "whoami") {
  process.exitCode = await whoamiCommand(argv.slice(1));
  process.exit(process.exitCode);
}
if (argv[0] === "logout") {
  process.exitCode = logoutCommand();
  process.exit(process.exitCode);
}

const options = parseArgs(argv);

// The repository first: setup writes `.zelio/` into it, the registry and the
// one-board check key on it, and login sends the browser to its board. Login is
// per machine, so asking here costs a signed-in person nothing.
if (!options.rootExplicit && !options.demo) {
  const chosen = await chooseBoardRoot({ cwd: options.root, isTTY: Boolean(process.stdin.isTTY) });
  if ("error" in chosen) {
    console.error(`\n  ${chosen.error}\n`);
    process.exit(1);
  }
  options.root = chosen.root;
}

// One board per repository. A second shares `.zelio/board.json`, dials the same
// cloud socket, and the two evict each other, so Pair phone fails half the time.
// The registry row alone could be a reused pid; a board that answers on its port
// is the proof.
{
  const running = liveBoardFor(defaultRegistryFile(), options.root);
  if (running && (await boardAnswers(running.port))) {
    console.error(
      `\n  A board for this repo is already running on http://127.0.0.1:${running.port} ` +
        `(pid ${running.pid}). Use that one, or stop it before starting another.\n`,
    );
    process.exit(1);
  }
}

const zelioDir = join(options.root, ".zelio");
try {
  await runSetup({
    root: options.root,
    demo: options.demo,
    explicitHarness: options.harness ?? process.env.ZELIO_HARNESS,
    force: false,
  });
} catch (error) {
  console.error(`\n  ${error instanceof Error ? error.message : "setup failed"}\n`);
  process.exit(1);
}
const token = loadOrCreateToken(zelioDir);
const boardRegistry = defaultRegistryFile();

mkdirSync(zelioDir, { recursive: true });
const agentPath = ensureAgentBin(zelioDir);
const db = new ZelioDb(join(zelioDir, "zelio.db"));
if (options.demo) seedDemoBoard(db);

// A run is a stream from a model provider, so the machine sleeping mid-turn
// ends it. The assertion is held only while something is running: an idle board
// has no reason to keep a laptop out of sleep, and `--keep-awake` is asked for
// per run, not installed on the machine.
const keepAwake = options.keepAwake ? createKeepAwake() : null;

// Another folder's board may already hold the default port. Pick before the app
// is built, because its origin check is bound to the port it serves on.
const port = await choosePort(options.port, options.portExplicit);
if (port === null) {
  console.error(
    options.portExplicit
      ? `\n  Port ${options.port} is already in use. Pick another with --port <n>.\n`
      : `\n  Ports ${options.port}-${options.port + PORT_ATTEMPTS - 1} are all in use. ` +
          "Close another board or pick a port with --port <n>.\n",
  );
  process.exit(1);
}
options.port = port;

const webRoot = join(here, "web");
// The phone compares this with /api/version. A commit is a good build identity
// for a local server; an explicit env var wins when a packager has a better one.
const build =
  process.env.ZELIO_BUILD_HASH?.trim() || (await readHead(options.root))?.slice(0, 12) || "dev";
// The pair route asks this for a fresh one-time code. The tunnel is created
// after login so it can use the API the login actually chose.
let relay: ReturnType<typeof createBoardRelay> | null = null;
const app = createApp({
  db,
  token,
  port: options.port,
  build,
  cliVersion: readPackageVersion(here),
  webRoot: existsSync(webRoot) ? webRoot : undefined,
  repoRoot: options.root,
  // Read from the credentials file per request: a new `zelio login` or a logout
  // shows without restarting the board.
  account: createAccountSource(),
  harness: options.harness,
  setup: fileSetupStore(),
  plannerThinking: options.plannerThinking,
  plannerToolBudget: options.plannerBudget,
  agentPath,
  // A finished run gets one read-only manager pass when it shows waste. Off
  // with ZELIO_RETRO=off; absent in tests, which must spawn nothing extra.
  // A stuck verified ticket gets one read-only consult of a stronger model before
  // the person is asked. Off with ZELIO_LEAD=off.
  leadEnabled: process.env.ZELIO_LEAD !== "off",
  // A live developer run is watched every 70s and may be steered mid-run, or
  // stopped for the lead. Off with ZELIO_WATCHDOG=off.
  watchdogEnabled: process.env.ZELIO_WATCHDOG !== "off",
  // A verified ticket whose checks pass is reviewed against the person's request
  // before it is published. Off with ZELIO_AUTO_REVIEW=off.
  autoReviewEnabled: process.env.ZELIO_AUTO_REVIEW !== "off",
  // Passing checks must also fail on the code before the change. Off with ZELIO_RED_CHECK=off.
  redCheckEnabled: process.env.ZELIO_RED_CHECK !== "off",
  // A verified ticket's tests are written, checked and reviewed before the code.
  // Off with ZELIO_TESTS_FIRST=off.
  ...(process.env.ZELIO_TESTS_FIRST === "off" ? { testsFirstEnabled: false } : {}),
  // A new task's reading: code search for this repo, read-only scouts for linked
  // repos. Off with ZELIO_RESEARCH=off.
  researchEnabled: process.env.ZELIO_RESEARCH !== "off",
  // While idle, a read-only scout on the developer model writes a short note per
  // source folder, rewritten when its files change. Off with ZELIO_AREA_NOTES=off.
  areaNotesEnabled: process.env.ZELIO_AREA_NOTES !== "off",
  retro:
    process.env.ZELIO_RETRO === "off"
      ? undefined
      : (input) =>
          basename(input.harness) === "pi"
            ? reviewRunWithManager(input, { command: input.harness })
            : Promise.resolve(null),
  phone: {
    pair: () => relay?.pair() ?? null,
    plannerQuestion: async (id) => {
      if (!relay) throw new Error("Phone alert unavailable: cloud relay is disconnected");
      await relay.plannerQuestion(id);
    },
  },
  onLiveChange: () => relay?.notifyChange(db.revision()),
  onRunsChange: keepAwake
    ? (running) => (running > 0 ? keepAwake.hold() : keepAwake.release())
    : undefined,
  // Warm the repo map while the person is still looking at the board, so the
  // first message does not pay for it.
  indexOnStart: true,
});

const url = `http://127.0.0.1:${options.port}/?t=${token}`;

// Listen before the login so the callback can redirect straight into this
// board. Nothing is opened yet: the panel still waits for a working session.
await new Promise<void>((ready, reject) => {
  const server = serve({ fetch: app.fetch, port: options.port, hostname: "127.0.0.1" }, () =>
    ready(),
  );
  server.on("error", reject);
});
// Listening, so another board can file a card here from now on.
registerBoard(boardRegistry, { root: options.root, port: options.port, pid: process.pid });

// The board is the panel; do not open it for someone who is not signed in.
// A usable login is reused, so only a first run, an expired session, or a
// change of API pays for the browser trip. Login flags such as --api-url and
// --no-open pass through with the same argv. On success the callback tab is
// sent to `url`, so the login tab becomes the board instead of a dead end.
let redirected = false;
const storedLogin = await checkStoredLogin(argv);
if (storedLogin.kind === "plan_required") {
  console.error(`\n  ${storedLogin.message}\n`);
  process.exit(1);
}
if (storedLogin.kind === "login") {
  const code = await loginCommand(argv, { openBrowser, returnTo: url });
  if (code !== 0) process.exit(code);
  redirected = true;
}

// Built after login so they capture the API the login actually chose.
const presence = createBoardPresence({ root: options.root, zelioDir });
relay = createBoardRelay({
  zelioDir,
  port: options.port,
  build,
  rev: () => db.revision(),
  app: { fetch: app.fetch },
});
// Every board write bumps the persisted revision and ticks the phone. The
// socket carries no content; the phone refetches the snapshot with its ETag.
db.onChange(() => relay?.notifyChange(db.revision()));
// One background alert per visible move, watched at the database so every
// transition counts: the app's routes, the allocator, a stalled run's
// escalation, and the merge watcher all end here.
const stopPushNudges = watchPushNudges(db, (move) => relay?.nudge(move));
presence.start();
relay.start();

console.log(`\n  ✓ Zelio is running\n`);
console.log(`  Board   ${url}`);
console.log(`  Local to this machine. Close it with Ctrl+C.\n`);
if (keepAwake) {
  console.log(
    process.platform === "darwin"
      ? "  Keeping the Mac awake while a run is live. Closing the lid still sleeps it.\n"
      : "  --keep-awake holds a sleep assertion on macOS only; ignored on this platform.\n",
  );
}
if (options.open && !redirected) openBrowser(url);

const shutdown = () => {
  unregisterBoard(boardRegistry, { root: options.root, pid: process.pid });
  keepAwake?.stop();
  stopPushNudges();
  presence.stop();
  relay?.stop();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
