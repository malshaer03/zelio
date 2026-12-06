import { execFile, spawn } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { listCodexModels } from "./codex-client.js";
import { listAgentModels, type ModelList } from "./models.js";

export interface HarnessDefinition {
  id: "pi" | "codex" | "claude" | "opencode";
  label: string;
  command: string;
  install: string[];
}

export const HARNESSES: readonly HarnessDefinition[] = [
  {
    id: "pi",
    label: "pi",
    command: "pi",
    install: ["install", "-g", "--ignore-scripts", "@earendil-works/pi-coding-agent"],
  },
  {
    id: "codex",
    label: "Codex",
    command: "codex",
    install: ["install", "-g", "@openai/codex"],
  },
  {
    id: "claude",
    label: "Claude Code",
    command: "claude",
    install: ["install", "-g", "@anthropic-ai/claude-code"],
  },
  {
    id: "opencode",
    label: "OpenCode",
    command: "opencode",
    install: ["install", "-g", "opencode-ai"],
  },
];

export interface HarnessDetection {
  id: string;
  label: string;
  command: string;
  installed: boolean;
  version: string | null;
}

export type HarnessAuth =
  | { ok: true; method: "chatgpt" | "api-key" | "claude.ai" | "none" }
  | { ok: false; message: string };

interface DetectDeps {
  resolve?: (id: string) => Promise<string | null>;
  version?: (command: string) => Promise<string | null>;
}

interface AuthDeps {
  loginStatus?: (command: string) => Promise<{ stdout: string; stderr: string }>;
  piAuthCheck?: (command: string, model: string) => Promise<string>;
  claudeAuthStatus?: (command: string) => Promise<string>;
  opencodeAuthList?: (command: string) => Promise<string>;
  resolve?: (id: string) => Promise<string | null>;
}

export interface PiProviderAuth {
  claude: HarnessAuth;
  codex: HarnessAuth;
}

interface ModelDeps {
  listFlag?: (command: string) => Promise<ModelList>;
  listCodex?: (command: string) => Promise<ModelList>;
  listOpencode?: (command: string) => Promise<string>;
  /** Reads a harness settings file; a missing or unreadable one is undefined. */
  readSettings?: (path: string) => unknown;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

const textField = (value: unknown, key: string): string => {
  if (!value || typeof value !== "object") return "";
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field.trim() : "";
};

/**
 * The model Claude Code runs with no `--model`: `ANTHROPIC_MODEL`, else the
 * `model` in its user settings. Neither set leaves the account's default,
 * which only the CLI knows.
 */
function claudeDefaultModel(deps: ModelDeps): string | null {
  const env = deps.env ?? process.env;
  const fromEnv = env.ANTHROPIC_MODEL?.trim();
  if (fromEnv) return fromEnv;
  const dir = env.CLAUDE_CONFIG_DIR?.trim() || join(deps.home ?? homedir(), ".claude");
  return textField((deps.readSettings ?? readJson)(join(dir, "settings.json")), "model") || null;
}

/** Pi's `defaultProvider`/`defaultModel` settings, as the `provider/model` its list prints. */
function piDefaultModel(deps: ModelDeps): string | null {
  const env = deps.env ?? process.env;
  const dir = env.PI_CODING_AGENT_DIR?.trim() || join(deps.home ?? homedir(), ".pi", "agent");
  const settings = (deps.readSettings ?? readJson)(join(dir, "settings.json"));
  const model = textField(settings, "defaultModel");
  if (!model) return null;
  const provider = textField(settings, "defaultProvider");
  return provider && !model.includes("/") ? `${provider}/${model}` : model;
}

/**
 * OpenCode's `model` from its global config (`OPENCODE_CONFIG` names another
 * file). A project's own opencode.json may override it per worktree; that one
 * only the run can see.
 */
function opencodeDefaultModel(deps: ModelDeps): string | null {
  const env = deps.env ?? process.env;
  const path =
    env.OPENCODE_CONFIG?.trim() ||
    join(
      env.XDG_CONFIG_HOME?.trim() || join(deps.home ?? homedir(), ".config"),
      "opencode",
      "opencode.json",
    );
  return textField((deps.readSettings ?? readJson)(path), "model") || null;
}

/** `opencode models` prints one `provider/model` per line. */
export function parseOpencodeModels(stdout: string): string[] {
  const seen = new Set<string>();
  for (const line of stdout.split("\n")) {
    const id = line.trim();
    if (/^[\w.@-]+\/\S+$/.test(id)) seen.add(id);
  }
  return [...seen];
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: "utf8" }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

function runLoginStatus(command: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(command, ["login", "status"], { encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({ stdout, stderr });
    });
  });
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function definitionFor(idOrCommand: string): HarnessDefinition | null {
  const name = basename(idOrCommand);
  return (
    HARNESSES.find((harness) => harness.id === idOrCommand || harness.command === name) ?? null
  );
}

async function npmGlobalBin(): Promise<string | null> {
  try {
    const prefix = (await run("npm", ["prefix", "-g"])).trim().split("\n")[0] ?? "";
    return prefix ? join(prefix, "bin") : null;
  } catch {
    return null;
  }
}

/**
 * A command may be found on PATH, or in the npm global bin right after an
 * install, or in a standalone installer's home-dir bin (~/.local/bin, or
 * ~/.<command>/bin as OpenCode's installer uses). The returned path is
 * absolute; the setup file still stores the harness id, not a path that rots.
 */
export async function resolveHarnessCommand(idOrCommand: string): Promise<string | null> {
  if (idOrCommand.includes("/") || idOrCommand.includes("\\")) {
    return executable(idOrCommand) ? idOrCommand : null;
  }

  const definition = definitionFor(idOrCommand);
  const command = definition?.command ?? idOrCommand;
  try {
    const found = (await run("which", [command])).trim().split("\n")[0] ?? "";
    if (found) return found;
  } catch {
    // Fall through to the two install locations.
  }

  const npmBin = await npmGlobalBin();
  if (npmBin) {
    const candidate = join(npmBin, command);
    if (executable(candidate)) return candidate;
  }

  const local = join(homedir(), ".local", "bin", command);
  if (executable(local)) return local;

  // OpenCode's own installer puts the binary under ~/.opencode/bin.
  const ownBin = join(homedir(), `.${command}`, "bin", command);
  return executable(ownBin) ? ownBin : null;
}

/**
 * The first line of `--version`, without a trailing parenthesised tag:
 * `2.1.311 (Claude Code)` becomes `2.1.311`, and `codex-cli 0.150.1` is kept.
 */
export function parseHarnessVersion(output: string): string | null {
  const line = output.trim().split("\n")[0] ?? "";
  const version = line.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return version || null;
}

async function readVersion(command: string): Promise<string | null> {
  try {
    return parseHarnessVersion(await run(command, ["--version"]));
  } catch {
    return null;
  }
}

export async function detectHarnesses(deps: DetectDeps = {}): Promise<HarnessDetection[]> {
  const resolve = deps.resolve ?? resolveHarnessCommand;
  const version = deps.version ?? readVersion;
  return Promise.all(
    HARNESSES.map(async (harness) => {
      const resolved = await resolve(harness.id);
      if (!resolved) {
        return {
          id: harness.id,
          label: harness.label,
          command: harness.command,
          installed: false,
          version: null,
        };
      }
      return {
        id: harness.id,
        label: harness.label,
        command: harness.command,
        installed: true,
        version: await version(resolved),
      };
    }),
  );
}

export function installHarness(id: string): Promise<void> {
  const harness = definitionFor(id);
  if (!harness) return Promise.reject(new Error(`unknown harness: ${id}`));

  return new Promise((resolve, reject) => {
    const child = spawn("npm", harness.install, { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`npm install for ${harness.label} exited ${code ?? "without a code"}`));
    });
  });
}

/** The tested protocol floor for the app-server surface Zelio uses. */
export const CODEX_MIN_VERSION = "0.150.0";

export function checkHarnessVersion(version: string | null): boolean {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major !== 0) return major > 0;
  if (minor !== 150) return minor > 150;
  return patch >= 0;
}

const AUTH_MESSAGE =
  "Codex is installed but not signed in. Run codex login, or " +
  "printenv OPENAI_API_KEY | codex login --with-api-key.";

const PI_PROVIDER_MODELS = {
  claude: "anthropic/claude-sonnet-4-5",
  codex: "openai-codex/gpt-5",
} as const;

function runPiAuthCheck(command: string, model: string): Promise<string> {
  return run(command, ["auth", "check", "--model", model]);
}

/** Check one Pi model without exposing stored credentials to the web client. */
export async function checkPiModelAuth(model: string, deps: AuthDeps = {}): Promise<HarnessAuth> {
  const command = (await (deps.resolve ?? resolveHarnessCommand)("pi")) ?? "pi";
  return checkPiProvider(command, model, deps);
}

async function checkPiProvider(
  command: string,
  model: string,
  deps: AuthDeps,
): Promise<HarnessAuth> {
  try {
    const output = (await (deps.piAuthCheck ?? runPiAuthCheck)(command, model)).trim();
    if (output === "ready") return { ok: true, method: "none" };
    return {
      ok: false,
      message:
        `pi could not confirm authentication for ${model}. ` +
        `Run pi auth check --model ${model} and authenticate that provider in pi.`,
    };
  } catch {
    return {
      ok: false,
      message:
        `pi could not check authentication for ${model}. ` +
        `Run pi auth check --model ${model} and ensure this pi version supports auth check.`,
    };
  }
}

export async function checkPiProviderAuth(deps: AuthDeps = {}): Promise<PiProviderAuth> {
  const command = (await (deps.resolve ?? resolveHarnessCommand)("pi")) ?? "pi";
  const [claude, codex] = await Promise.all([
    checkPiProvider(command, PI_PROVIDER_MODELS.claude, deps),
    checkPiProvider(command, PI_PROVIDER_MODELS.codex, deps),
  ]);
  return { claude, codex };
}

const CLAUDE_AUTH_MESSAGE = "Claude Code is installed but not signed in. Run claude auth login.";

function runClaudeAuthStatus(command: string): Promise<string> {
  return run(command, ["auth", "status"]);
}

/** `claude auth status` prints JSON; anything that is not a login is a failure. */
async function checkClaudeAuth(command: string, deps: AuthDeps): Promise<HarnessAuth> {
  try {
    const output = await (deps.claudeAuthStatus ?? runClaudeAuthStatus)(command);
    const status: unknown = JSON.parse(output);
    if (typeof status !== "object" || status === null || !("loggedIn" in status)) {
      return { ok: false, message: CLAUDE_AUTH_MESSAGE };
    }
    if (status.loggedIn !== true) return { ok: false, message: CLAUDE_AUTH_MESSAGE };
    const method = "authMethod" in status ? status.authMethod : undefined;
    if (method === "claude.ai") return { ok: true, method: "claude.ai" };
    if (method === "api_key") return { ok: true, method: "api-key" };
    return { ok: true, method: "none" };
  } catch {
    return { ok: false, message: CLAUDE_AUTH_MESSAGE };
  }
}

const OPENCODE_AUTH_MESSAGE =
  "OpenCode is installed but has no provider connected. Run opencode auth login.";

function runOpencodeAuthList(command: string): Promise<string> {
  return run(command, ["auth", "list"]);
}

/**
 * `opencode auth list` prints one row per connected provider, stored or read
 * from the environment. No row means no model can answer a run.
 */
async function checkOpencodeAuth(command: string, deps: AuthDeps): Promise<HarnessAuth> {
  try {
    const output = await (deps.opencodeAuthList ?? runOpencodeAuthList)(command);
    const rows = output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /\b(stored|environment)\s*$/i.test(line));
    return rows.length > 0
      ? { ok: true, method: "none" }
      : { ok: false, message: OPENCODE_AUTH_MESSAGE };
  } catch {
    return { ok: false, message: OPENCODE_AUTH_MESSAGE };
  }
}

export async function checkHarnessAuth(id: string, deps: AuthDeps = {}): Promise<HarnessAuth> {
  if (id === "opencode") {
    const command = (await (deps.resolve ?? resolveHarnessCommand)("opencode")) ?? "opencode";
    return checkOpencodeAuth(command, deps);
  }
  if (id === "pi") {
    const providers = await checkPiProviderAuth(deps);
    return providers.claude.ok || providers.codex.ok
      ? { ok: true, method: "none" }
      : {
          ok: false,
          message: `${providers.claude.message}\n${providers.codex.message}`,
        };
  }
  if (id === "claude") {
    const command = (await (deps.resolve ?? resolveHarnessCommand)("claude")) ?? "claude";
    return checkClaudeAuth(command, deps);
  }
  if (id !== "codex")
    return { ok: false, message: `Unsupported harness authentication check: ${id}` };

  const command = (await resolveHarnessCommand("codex")) ?? "codex";
  let output = "";
  try {
    const result = deps.loginStatus
      ? await deps.loginStatus(command)
      : await runLoginStatus(command);
    output = `${result.stdout}\n${result.stderr}`;
  } catch {
    return { ok: false, message: AUTH_MESSAGE };
  }

  if (/API key/i.test(output)) return { ok: true, method: "api-key" };
  if (/ChatGPT/i.test(output) || /^\s*Logged in\b/i.test(output)) {
    return { ok: true, method: "chatgpt" };
  }
  return { ok: false, message: AUTH_MESSAGE };
}

/** Claude Code has no list command; these are the model aliases its CLI accepts. */
const CLAUDE_MODEL_ALIASES = ["fable", "opus", "sonnet", "haiku"] as const;

export async function listHarnessModels(command: string, deps: ModelDeps = {}): Promise<ModelList> {
  if (basename(command) === "codex") {
    return (deps.listCodex ?? listCodexModels)(command);
  }
  if (basename(command) === "opencode") {
    try {
      const stdout = await (deps.listOpencode ?? ((value) => run(value, ["models"])))(command);
      return {
        models: parseOpencodeModels(stdout),
        error: null,
        defaultModel: opencodeDefaultModel(deps),
      };
    } catch (cause) {
      return {
        models: [],
        error: cause instanceof Error ? cause.message : "opencode models failed",
        defaultModel: opencodeDefaultModel(deps),
      };
    }
  }
  if (basename(command) === "claude") {
    return {
      models: [...CLAUDE_MODEL_ALIASES],
      error: null,
      defaultModel: claudeDefaultModel(deps),
    };
  }
  const listed = await (deps.listFlag ?? listAgentModels)(command);
  if (basename(command) !== "pi" || listed.defaultModel !== undefined) return listed;
  return { ...listed, defaultModel: piDefaultModel(deps) };
}

/**
 * Whether `model` can run on `command`. An empty model or an unknown list
 * (the harness could not be asked) cannot be checked, so it passes. Claude's
 * list holds aliases only, and a full `claude-*` id is valid too. Pi lists
 * `provider/id`, so a bare id matches its suffix.
 */
export function modelFitsHarness(
  command: string,
  model: string,
  listed: readonly string[],
): boolean {
  if (model === "" || listed.length === 0) return true;
  if (listed.includes(model)) return true;
  if (basename(command) === "claude" && model.startsWith("claude-")) return true;
  return listed.some((entry) => entry.endsWith(`/${model}`));
}
