import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { defaultSettingsPath } from "../cloud/credentials.js";

/**
 * The machine's first-run choice. It is not board config: one harness and one
 * model follow the person into every repo they open with Zelio.
 */
export interface SetupConfig {
  version: 1;
  harness: string;
  model: string;
  /** Planner default. Falls back to the legacy shared model when absent. */
  plannerModel: string;
  /** Developer default for runs without a profile-specific model. */
  developerModel: string;
  modelChosen: boolean;
  /** When the harness was made ready. The model dialog has its own flag. */
  completedAt: string | null;
}

export interface SetupStore {
  read(): SetupConfig;
  save(patch: Partial<SetupConfig>): SetupConfig;
}

const EMPTY: SetupConfig = {
  version: 1,
  harness: "",
  model: "",
  plannerModel: "",
  developerModel: "",
  modelChosen: false,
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
  const model = text(record.model);
  const plannerModel = typeof record.plannerModel === "string" ? text(record.plannerModel) : model;
  const developerModel =
    typeof record.developerModel === "string" ? text(record.developerModel) : model;
  return {
    version: 1,
    harness: text(record.harness),
    model,
    plannerModel,
    developerModel,
    // A model on disk is a choice even if an older file forgot the flag.
    modelChosen:
      Boolean(record.modelChosen) ||
      model.length > 0 ||
      plannerModel.length > 0 ||
      developerModel.length > 0,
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
    model: patch.model === undefined ? current.model : text(patch.model),
    plannerModel:
      patch.plannerModel === undefined ? current.plannerModel : text(patch.plannerModel),
    developerModel:
      patch.developerModel === undefined ? current.developerModel : text(patch.developerModel),
    modelChosen: patch.modelChosen === undefined ? current.modelChosen : Boolean(patch.modelChosen),
    completedAt:
      patch.completedAt === undefined ? current.completedAt : text(patch.completedAt) || null,
  };
  if (
    patch.model !== undefined &&
    patch.plannerModel === undefined &&
    patch.developerModel === undefined
  ) {
    next.plannerModel = next.model;
    next.developerModel = next.model;
  }
  if (
    next.model &&
    patch.modelChosen === undefined &&
    patch.plannerModel === undefined &&
    patch.developerModel === undefined
  ) {
    next.modelChosen = true;
  }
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
