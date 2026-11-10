import { execFile, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { listAgentModels, type ModelList } from "./models.js";

export interface HarnessDefinition {
  id: "pi" | "codex";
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
];

export interface HarnessDetection {
  id: string;
  label: string;
  command: string;
  installed: boolean;
  version: string | null;
}

export type HarnessAuth =
  | { ok: true; method: "chatgpt" | "api-key" | "none" }
  | { ok: false; message: string };

interface DetectDeps {
  resolve?: (id: string) => Promise<string | null>;
  version?: (command: string) => Promise<string | null>;
}

interface AuthDeps {
  loginStatus?: (command: string) => Promise<{ stdout: string; stderr: string }>;
  piAuthCheck?: (command: string, model: string) => Promise<string>;
  resolve?: (id: string) => Promise<string | null>;
}

export interface PiProviderAuth {
  claude: HarnessAuth;
  codex: HarnessAuth;
}

interface ModelDeps {
  listFlag?: (command: string) => Promise<ModelList>;
  listCodex?: (command: string) => Promise<ModelList>;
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
 * install, or in the standalone installer's home-dir bin. The returned path is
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
  return executable(local) ? local : null;
}

async function readVersion(command: string): Promise<string | null> {
  try {
    const output = await run(command, ["--version"]);
    return output.trim().split("\n")[0] || null;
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

export async function checkHarnessAuth(id: string, deps: AuthDeps = {}): Promise<HarnessAuth> {
  if (id === "pi") {
    const providers = await checkPiProviderAuth(deps);
    return providers.claude.ok || providers.codex.ok
      ? { ok: true, method: "none" }
      : {
          ok: false,
          message: `${providers.claude.message}\n${providers.codex.message}`,
        };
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

export async function listHarnessModels(command: string, deps: ModelDeps = {}): Promise<ModelList> {
  if (basename(command) === "codex") {
    if (deps.listCodex) return deps.listCodex(command);
    return { models: [], error: "Codex model discovery is not wired yet" };
  }
  return (deps.listFlag ?? listAgentModels)(command);
}
