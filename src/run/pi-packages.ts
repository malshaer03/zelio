import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/**
 * `--no-extensions` keeps discovered and project extensions out of a board run,
 * but it also drops the user's installed pi packages — and a package can be the
 * only provider of a model the picker offers. `kilo/kilo-auto/balanced` lives in
 * the kilo provider package, so a run that picks it dies at startup with
 * `Model "kilo/kilo-auto/balanced" not found`.
 *
 * The installed package directories are loaded by path instead: discovered
 * extensions stay out, and `--no-approve` keeps `pi list` to personal packages,
 * because a ticket repository's own project packages must never load in a run.
 * The user's own extension files load by path too, for the same reason: a
 * provider package can depend on a personal hook (command-code's session-id
 * header), and `--no-extensions` drops those along with everything else.
 */

/** The installed directories from `pi list`'s personal-packages section. */
export function parsePiListPackages(stdout: string): string[] {
  const dirs: string[] = [];
  let personal = false;
  for (const rawLine of stdout.split("\n")) {
    const label = rawLine.trim();
    if (/packages:$/i.test(label)) {
      personal = /user packages:/i.test(label);
      continue;
    }
    // A source row is a spec such as `npm:pi-subagents`; the row under it is
    // the installed directory. A local package's source is its own path, and
    // loading that path is exactly right.
    if (personal && isAbsolute(label) && !dirs.includes(label)) dirs.push(label);
  }
  return dirs;
}

export interface PiPackageDeps {
  /** Stands in for `pi list --no-approve` so tests never spawn the CLI. */
  list?: (command: string) => string;
  /** `fs.existsSync` by default; injectable so tests need no directories. */
  exists?: (dir: string) => boolean;
  /** The pi agent dir holding personal extensions; tests point it nowhere. */
  agentDir?: () => string;
  /** Directory listing for the extensions dir; injectable so tests need no files. */
  readDir?: (dir: string) => string[];
}

/** A harness's packages change rarely; re-ask pi only after this long. */
const CACHE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; args: string[] }>();

/**
 * `-e` arguments that load the user's personal pi packages and extension
 * files beside `--no-extensions`, so a package provider keeps resolving a
 * picked model — and the hooks it depends on keep firing.
 * Empty when the harness cannot list packages or has none installed.
 */
export function piPackageExtensionArgs(command: string, deps: PiPackageDeps = {}): string[] {
  const now = Date.now();
  const hit = cache.get(command);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.args;
  const args = loadPersonalPackageArgs(command, deps);
  cache.set(command, { at: now, args });
  return args;
}

function loadPersonalPackageArgs(command: string, deps: PiPackageDeps): string[] {
  let stdout: string;
  try {
    stdout = (deps.list ?? defaultList)(command);
  } catch {
    return [];
  }
  const exists = deps.exists ?? existsSync;
  const args: string[] = [];
  for (const dir of parsePiListPackages(stdout)) {
    if (exists(dir)) args.push("-e", dir);
  }
  // Personal extension *files* ride along for the same reason packages do:
  // a provider can depend on a hook that lives there — command-code's
  // session-id header is injected by exactly such a file, and without it the
  // provider refuses every turn. Project extensions stay out: only the
  // user's own agent dir is read, never the ticket repository's.
  const agentDir = (deps.agentDir ?? defaultAgentDir)();
  const extensionsDir = join(agentDir, "extensions");
  let entries: string[] = [];
  try {
    entries = (deps.readDir ?? defaultReadDir)(extensionsDir);
  } catch {
    entries = [];
  }
  for (const entry of entries.toSorted()) {
    if (/\.(ts|js|mjs|cjs)$/.test(entry)) args.push("-e", join(extensionsDir, entry));
  }
  return args;
}

function defaultAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

function defaultReadDir(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
}

function defaultList(command: string): string {
  return execFileSync(command, ["list", "--no-approve"], {
    encoding: "utf8",
    timeout: 5_000,
  });
}
