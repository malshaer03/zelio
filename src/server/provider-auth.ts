import { spawn } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { checkHarnessAuth, resolveHarnessCommand, type HarnessAuth } from "../run/harnesses.js";
import { ptyEnv, spawnPty, type PtyProcess, type PtySpawn } from "./terminal.js";

/** The two CLIs whose own login the Providers page starts. */
export const SIGN_IN_COMMANDS = {
  claude: { label: "Claude Code", args: ["auth", "login"] },
  codex: { label: "Codex", args: ["login"] },
} as const;

export type SignInId = keyof typeof SIGN_IN_COMMANDS;

/** The Providers rows that take a key, and the store each key is written to. */
export const KEY_TARGETS = {
  openai: { store: "codex" },
  piOpenAIKey: { store: "pi", provider: "openai" },
  deepseek: { store: "pi", provider: "deepseek" },
  googleApiKey: { store: "pi", provider: "google" },
} as const;

export type KeyId = keyof typeof KEY_TARGETS;

export interface SignInState {
  state: "idle" | "running" | "failed";
  /** The CLI's own words when a login ended without signing in. */
  message?: string;
}

export function isSignInId(value: string): value is SignInId {
  return Object.hasOwn(SIGN_IN_COMMANDS, value);
}

export function isKeyId(value: string): value is KeyId {
  return Object.hasOwn(KEY_TARGETS, value);
}

export interface SignInDeps {
  resolve?: (id: string) => Promise<string | null>;
  spawn?: PtySpawn;
  checkAuth?: (id: string) => Promise<HarnessAuth>;
  /** A login nobody finishes is stopped after this long. */
  timeoutMs?: number;
}

export interface KeyDeps {
  resolve?: (id: string) => Promise<string | null>;
  /** Stands in for `codex login --with-api-key` so a test never runs the real CLI. */
  codex?: (command: string, key: string) => Promise<void>;
  /** pi's auth.json. Defaults to the file pi reads under the home directory. */
  piAuthFile?: string;
}

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_LIMIT = 4_000;
const MESSAGE_LIMIT = 400;
const TIMEOUT_MESSAGE = "Sign-in timed out before it finished. Try again.";

export class SignInBusyError extends Error {}

export class ProviderKeyError extends Error {
  readonly status: 409 | 500;

  constructor(status: 409 | 500, message: string) {
    super(message);
    this.status = status;
  }
}

/** Strips colour and cursor codes, so the row shows the CLI's words. */
function plainText(output: string): string {
  return (
    output
      // oxlint-disable-next-line no-control-regex -- the escape byte is what this strips
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
      .replace(/\r/g, "")
      .trim()
  );
}

interface Run {
  state: SignInState["state"];
  message?: string;
}

/**
 * Runs each CLI's own login under a pseudoterminal, one at a time per CLI. The
 * exit code is not the answer: a row is signed in only when the CLI's own check
 * passes after the login ends, so a login that exits without a sign-in fails.
 */
export class ProviderSignIns {
  private readonly deps: SignInDeps;
  private readonly runs: Record<SignInId, Run> = {
    claude: { state: "idle" },
    codex: { state: "idle" },
  };

  constructor(deps: SignInDeps = {}) {
    this.deps = deps;
  }

  /** The state each row reads on the status refresh. */
  snapshot(): Record<SignInId, SignInState> {
    return { claude: this.stateOf("claude"), codex: this.stateOf("codex") };
  }

  /** Starts the login. A second start while one runs is refused, not queued. */
  async start(id: SignInId): Promise<SignInState> {
    const { label, args } = SIGN_IN_COMMANDS[id];
    if (this.runs[id].state === "running") {
      throw new SignInBusyError(`${label} sign-in is already running`);
    }
    const command = await (this.deps.resolve ?? resolveHarnessCommand)(id);
    if (!command) {
      this.runs[id] = { state: "failed", message: `${label} is not installed on this machine.` };
      return this.stateOf(id);
    }

    // The run is marked running only once the pty exists: a spawn that throws
    // (node-pty missing, its helper not executable) must not leave the row waiting.
    let pty: PtyProcess;
    try {
      pty = (this.deps.spawn ?? spawnPty)({
        shell: command,
        args: [...args],
        cwd: homedir(),
        env: ptyEnv(),
        cols: 100,
        rows: 30,
      });
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      this.runs[id] = { state: "failed", message: `Could not start ${label} sign-in: ${reason}` };
      return this.stateOf(id);
    }
    this.runs[id] = { state: "running" };
    let output = "";
    let timedOut = false;
    pty.onData((data) => {
      output = (output + data).slice(-OUTPUT_LIMIT);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      pty.kill();
    }, this.deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
    pty.onExit(() => {
      clearTimeout(timer);
      void this.settle(id, timedOut ? TIMEOUT_MESSAGE : plainText(output));
    });
    return this.stateOf(id);
  }

  /** The CLI's exit is not the answer; its own check after the exit is. */
  private async settle(id: SignInId, cliMessage: string): Promise<void> {
    const check = this.deps.checkAuth ?? checkHarnessAuth;
    const auth = await check(id).catch((): HarnessAuth => ({
      ok: false,
      message: `${SIGN_IN_COMMANDS[id].label} could not be checked after sign-in.`,
    }));
    if (auth.ok) {
      this.runs[id] = { state: "idle" };
      return;
    }
    this.runs[id] = {
      state: "failed",
      message: cliMessage.slice(-MESSAGE_LIMIT) || auth.message,
    };
  }

  private stateOf(id: SignInId): SignInState {
    return { ...this.runs[id] };
  }
}

function defaultPiAuthFile(): string {
  return join(homedir(), ".pi", "agent", "auth.json");
}

/**
 * Writes a key where the provider's own check reads it. The key is never
 * returned, logged, or put in an error message.
 */
export async function saveProviderKey(id: KeyId, key: string, deps: KeyDeps = {}): Promise<void> {
  const target = KEY_TARGETS[id];
  if (target.store === "codex") {
    const command = await (deps.resolve ?? resolveHarnessCommand)("codex");
    if (!command) throw new ProviderKeyError(409, "Codex is not installed on this machine.");
    await (deps.codex ?? saveWithCodexLogin)(command, key);
    return;
  }
  await savePiKey(deps.piAuthFile ?? defaultPiAuthFile(), target.provider, key);
}

/** `codex login --with-api-key` reads the key from stdin, so it never reaches argv. */
function saveWithCodexLogin(command: string, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, ["login", "--with-api-key"], { stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-OUTPUT_LIMIT);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (cause) => {
      reject(new ProviderKeyError(500, `Could not run codex login: ${cause.message}`));
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else {
        const message = plainText(output).split(key).join("[key]");
        reject(new ProviderKeyError(500, message || "codex login did not save the key."));
      }
    });
    child.stdin.end(`${key}\n`);
  });
}

/** pi keeps one entry per provider in auth.json; every other entry is left as it is. */
async function savePiKey(file: string, provider: string, key: string): Promise<void> {
  const store = await readPiAuth(file);
  const existing = store[provider] as { type?: unknown } | null | undefined;
  if (existing && existing.type !== "api_key") {
    throw new ProviderKeyError(
      409,
      `pi already has a sign-in for ${provider}. Remove it in pi, then save the key here.`,
    );
  }
  store[provider] = { type: "api_key", key };
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, file);
}

async function readPiAuth(file: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw cause;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ProviderKeyError(
      409,
      "pi's auth.json is not a JSON object, so Zelio will not overwrite it. Fix it in pi first.",
    );
  }
  return parsed as Record<string, unknown>;
}
