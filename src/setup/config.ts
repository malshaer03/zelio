import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { defaultSettingsPath } from "../cloud/credentials.js";

/**
 * The machine's first-run choice: the harness that follows the person into
 * every repo they open with Zelio. Models are not machine config; the board
 * settings and the Agents page choose them. Older files may still carry model
 * keys; they are ignored.
 */
export interface SetupConfig {
  version: 1;
  harness: string;
  /** When the harness was made ready. */
  completedAt: string | null;
}

export interface SetupStore {
  read(): SetupConfig;
  save(patch: Partial<SetupConfig>): SetupConfig;
}

const EMPTY: SetupConfig = {
  version: 1,
  harness: "",
  completedAt: null,
};

export function defaultSetupPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  return join(dirname(defaultSettingsPath(env, platform, home)), "setup.json");
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function loadSetup(file: string = defaultSetupPath()): SetupConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { ...EMPTY };
  }

  if (!raw || typeof raw !== "object") return { ...EMPTY };
  const record = raw as Record<string, unknown>;
  return {
    version: 1,
    harness: text(record.harness),
    completedAt: text(record.completedAt) || null,
  };
}

export function saveSetup(
  patch: Partial<SetupConfig>,
  file: string = defaultSetupPath(),
): SetupConfig {
  const current = loadSetup(file);
  const next = mergeSetup(current, patch);

  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  chmodSync(file, 0o600);
  return next;
}

function mergeSetup(current: SetupConfig, patch: Partial<SetupConfig>): SetupConfig {
  const next: SetupConfig = {
    ...current,
    ...patch,
    version: 1,
    harness: patch.harness === undefined ? current.harness : text(patch.harness),
    completedAt:
      patch.completedAt === undefined ? current.completedAt : text(patch.completedAt) || null,
  };
  return next;
}

export function fileSetupStore(file: string = defaultSetupPath()): SetupStore {
  return {
    read: () => loadSetup(file),
    save: (patch) => saveSetup(patch, file),
  };
}

/** Tests and an unconfigured board use a store that never touches the home dir. */
export function memorySetupStore(initial: Partial<SetupConfig> = {}): SetupStore {
  let value = mergeSetup({ ...EMPTY }, initial);
  return {
    read: () => ({ ...value }),
    save: (patch) => {
      value = mergeSetup(value, patch);
      return { ...value };
    },
  };
}
