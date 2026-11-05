#!/usr/bin/env node
// oxlint-disable no-await-in-loop -- the script is a sequential browser driver.
/**
 * Boot a throwaway demo board, screenshot the main routes, and clean up.
 *
 * The app is served from the built output, so this builds first, starts the
 * real CLI in a temp root, drives Chromium over CDP, and kills both children
 * in a `finally`. It is deliberately dependency-free: Node's fetch and
 * WebSocket are enough, and a local Chromium is the only requirement.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const ROUTES = [
  { name: "board", hash: "" },
  { name: "projects", hash: "#/projects" },
  { name: "workflows", hash: "#/workflows" },
  { name: "settings", hash: "#/settings" },
  { name: "insights", hash: "#/insights" },
  { name: "integrations", hash: "#/integrations" },
  { name: "agents", hash: "#/agents" },
  { name: "profile", hash: "#/profile" },
];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function usage() {
  return [
    "Usage: pnpm verify:ui [--out <dir>] [--theme light|dark] [--viewport WxH] [--mobile] [--no-build]",
    "",
    "  --out <dir>       where to write screenshots (default: artifacts/ui)",
    "  --theme <name>    set localStorage zelio.theme first, when supported",
    "  --viewport WxH    capture at this CSS viewport (default: 1440x1000)",
    "  --mobile          enable touch emulation and the mobile device metrics",
    "  --no-build        reuse the existing dist/ instead of building first",
    "",
    "Set CHROMIUM_BIN to point at a Chromium binary if discovery misses.",
  ].join("\n");
}

function parseViewport(value) {
  const match = /^(\d+)x(\d+)$/.exec(value ?? "");
  if (!match) throw new Error(`--viewport expects WxH, got ${value}`);
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 320 || height < 320) throw new Error(`viewport is too small: ${value}`);
  return { width, height };
}

function options(argv) {
  const parsed = {
    out: join(ROOT, "artifacts/ui"),
    theme: "",
    viewport: { width: 1440, height: 1000 },
    mobile: false,
    build: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") parsed.out = resolve(argv[++i] ?? parsed.out);
    else if (arg === "--theme") parsed.theme = String(argv[++i] ?? "");
    else if (arg === "--viewport") parsed.viewport = parseViewport(argv[++i]);
    else if (arg === "--mobile") parsed.mobile = true;
    else if (arg === "--no-build") parsed.build = false;
    else if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    } else {
      throw new Error(`unknown option: ${arg}\n\n${usage()}`);
    }
  }
  return parsed;
}

async function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.unref();
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

async function waitFor(check, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function probe(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
    return response.ok;
  } catch {
    return false;
  }
}

function findBrowser() {
  const candidates = [
    process.env.CHROMIUM_BIN,
    "/opt/homebrew/bin/chromium",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  for (const name of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]) {
    try {
      const found = execFileSync("which", [name], { encoding: "utf8" }).trim();
      if (found) return found;
    } catch {
      // Try the next name.
    }
  }
  throw new Error("no Chromium found; set CHROMIUM_BIN=/path/to/chromium");
}

function startDemo(root, port) {
  const child = spawn(
    process.execPath,
    [join(ROOT, "dist/cli.js"), "--demo", "--no-open", "--port", String(port), "--root", root],
    {
      cwd: ROOT,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  const keep = (chunk) => {
    output = (output + chunk).slice(-4_000);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  return { child, output: () => output };
}

function startChromium(browser, port, profile, viewport) {
  const child = spawn(
    browser,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--hide-scrollbars",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      `--window-size=${viewport.width},${viewport.height}`,
      "about:blank",
    ],
    {
      detached: process.platform !== "win32",
      stdio: "ignore",
    },
  );
  return child;
}

function stop(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") child.kill("SIGTERM");
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  }
}

class Cdp {
  static async connect(url) {
    if (typeof WebSocket === "undefined") {
      throw new Error("Node 22+ is required for the built-in WebSocket");
    }
    const socket = new WebSocket(url);
    await new Promise((done, fail) => {
      socket.addEventListener("open", () => done(), { once: true });
      socket.addEventListener(
        "error",
        () => fail(new Error("could not open the Chromium CDP socket")),
        { once: true },
      );
    });
    return new Cdp(socket);
  }

  constructor(socket) {
    this.socket = socket;
    this.next = 0;
    this.pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (!message.id || !this.pending.has(message.id)) return;
      const { done, fail } = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) fail(new Error(JSON.stringify(message.error)));
      else done(message.result);
    });
  }

  send(method, params = {}) {
    return new Promise((done, fail) => {
      const id = ++this.next;
      this.pending.set(id, { done, fail });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(JSON.stringify(result.exceptionDetails));
    }
    return result.result?.value;
  }

  async screenshot(file) {
    await sleep(700);
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(data, "base64"));
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // Already closed.
    }
  }
}

async function captureWorkflowEditor(cdp, outDir, prefix) {
  const opened = await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((item) => {
      const text = item.textContent?.trim();
      return text === "Set up workflow" || text === "Edit workflow";
    });
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!opened) return;
  await sleep(700);
  await cdp.screenshot(join(outDir, `${prefix}workflow-editor.png`));
  await cdp.evaluate(
    `document.querySelector('[aria-label="Close In Progress workflow"]')?.click()`,
  );
  await sleep(400);
}

async function captureDialogs(cdp, outDir, prefix) {
  const newTask = await cdp.evaluate(`(() => {
    const button = document.querySelector('[title="New task (n)"]');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (newTask) {
    await sleep(700);
    await cdp.screenshot(join(outDir, `${prefix}new-task.png`));
    await cdp.evaluate(`document.querySelector('[aria-label="Close new task"]')?.click()`);
    await sleep(400);
  }

  const search = await cdp.evaluate(`(() => {
    const button = document.querySelector('[aria-label="Search tickets"]');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (search) {
    await sleep(500);
    await cdp.screenshot(join(outDir, `${prefix}search.png`));
    await cdp.evaluate(`(() => {
      const input = document.querySelector('input[aria-label="Search tickets"]');
      if (input) input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      else document.querySelector('[data-overlay]')?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    })()`);
    await sleep(400);
  }

  const menu = await cdp.evaluate(`(() => {
    const button = document.querySelector('[aria-label="In Progress options"]');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (menu) {
    await sleep(300);
    await cdp.screenshot(join(outDir, `${prefix}column-menu.png`));
    await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
    await sleep(300);
  }

  const drawer = await cdp.evaluate(`(() => {
    const card = document.querySelector('main [role="button"]');
    if (!card) return false;
    card.click();
    return true;
  })()`);
  if (drawer) {
    await sleep(900);
    await cdp.screenshot(join(outDir, `${prefix}ticket-drawer.png`));

    const rail = await cdp.evaluate(`(() => {
      const button = document.querySelector('[aria-label="Comments"]');
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (rail) {
      await sleep(500);
      await cdp.screenshot(join(outDir, `${prefix}ticket-comments.png`));
      await cdp.evaluate(
        `document.querySelector('[aria-label="Collapse ticket sidebar"]')?.click()`,
      );
      await sleep(300);
    }

    await cdp.evaluate(`document.querySelector('[aria-label="Close ticket panel"]')?.click()`);
    await sleep(400);
  }
}

async function main() {
  const parsed = options(process.argv.slice(2));

  if (parsed.build) {
    console.log("building…");
    execFileSync("pnpm", ["build"], { cwd: ROOT, stdio: "inherit" });
  }
  if (!existsSync(join(ROOT, "dist/cli.js"))) {
    throw new Error("dist/cli.js is missing; run `pnpm build` first");
  }

  const browser = findBrowser();
  const outDir = parsed.out;
  mkdirSync(outDir, { recursive: true });

  const boardRoot = mkdtempSync(join(tmpdir(), "zelio-verify-"));
  const profile = mkdtempSync(join(tmpdir(), "zelio-verify-chrome-"));
  let server = null;
  let chromium = null;
  let cdp = null;

  try {
    const boardPort = await freePort();
    const debugPort = await freePort();
    server = startDemo(boardRoot, boardPort);

    const tokenFile = join(boardRoot, ".zelio/token");
    await waitFor(() => {
      if (server.child.exitCode !== null) {
        throw new Error(`demo server exited (${server.child.exitCode})\n${server.output()}`);
      }
      try {
        return readFileSync(tokenFile, "utf8").trim().length > 0;
      } catch {
        return false;
      }
    }, "the demo board token");

    const token = readFileSync(tokenFile, "utf8").trim();
    const url = `http://127.0.0.1:${boardPort}/?t=${encodeURIComponent(token)}`;
    await waitFor(() => probe(url), "the demo board");

    chromium = startChromium(browser, debugPort, profile, parsed.viewport);
    await waitFor(() => probe(`http://127.0.0.1:${debugPort}/json/version`), "Chromium");

    const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    const target = pages.find((page) => page.type === "page");
    if (!target) throw new Error("Chromium opened no page target");

    cdp = await Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: parsed.viewport.width,
      height: parsed.viewport.height,
      deviceScaleFactor: parsed.mobile ? 2 : 1,
      mobile: parsed.mobile,
    });
    if (parsed.mobile) {
      await cdp.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
    }
    await cdp.send("Page.navigate", { url });
    await sleep(1_500);

    if (parsed.theme) {
      await cdp.evaluate(`localStorage.setItem("zelio.theme", ${JSON.stringify(parsed.theme)})`);
      await cdp.send("Page.reload");
      await sleep(1_500);
    }

    for (const route of ROUTES) {
      if (route.hash) {
        await cdp.evaluate(`window.location.hash = ${JSON.stringify(route.hash)}`);
        await sleep(700);
      }
      const prefix = `${parsed.mobile ? "mobile-" : ""}${parsed.theme ? `${parsed.theme}-` : ""}`;
      const name = `${prefix}${route.name}.png`;
      await cdp.screenshot(join(outDir, name));
      console.log(`captured ${name}`);
      if (route.name === "board") {
        await captureDialogs(cdp, outDir, prefix);
      }
      if (route.name === "workflows") {
        await captureWorkflowEditor(cdp, outDir, prefix);
      }
    }

    console.log(`\nscreenshots: ${outDir}`);
  } finally {
    cdp?.close();
    stop(chromium);
    stop(server?.child);
    await sleep(300);
    rmSync(boardRoot, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`\nverify:ui failed: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
