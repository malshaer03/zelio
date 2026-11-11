import { basename } from "node:path";

import {
  checkHarnessVersion,
  HARNESSES,
  resolveHarnessCommand,
  type HarnessAuth,
  type HarnessDetection,
  type PiProviderAuth,
} from "../run/harnesses.js";
import type { ModelList } from "../run/models.js";
import type { SetupConfig } from "./config.js";

export interface Choice<T> {
  label: string;
  hint?: string;
  value: T;
}

/** The terminal surface setup needs. The CLI renders it; tests script it. */
export interface SetupUi {
  select<T>(title: string, choices: Choice<T>[]): Promise<T>;
  confirm(question: string, defaultYes?: boolean): Promise<boolean>;
  /** Waits for the person to act, such as signing in, then press Enter. */
  pause(message: string): Promise<void>;
  status(line: string): void;
  spinner<T>(label: string, work: () => Promise<T>): Promise<T>;
}

export interface EnsureSetupOptions {
  isTTY: boolean;
  existingBoard: boolean;
  demo: boolean;
  explicitHarness?: string;
  force?: boolean;
  load: () => SetupConfig;
  save: (patch: Partial<SetupConfig>) => SetupConfig;
  detect: () => Promise<HarnessDetection[]>;
  install: (id: string) => Promise<void>;
  auth: (id: string) => Promise<HarnessAuth>;
  providerAuth: () => Promise<PiProviderAuth>;
  listModels: (command: string) => Promise<ModelList>;
  ui: SetupUi;
}

const now = (): string => new Date().toISOString();

function manualInstall(id: string): string {
  const harness = HARNESSES.find((item) => item.id === id);
  if (!harness) return "Install " + id + " and run zelio again.";
  return "Install " + harness.label + " manually:\n  npm " + harness.install.join(" ");
}

function manualUpgrade(): string {
  return "Codex 0.150.0 or newer is required. Run npm install -g @openai/codex@latest.";
}

function knownHarness(command: string) {
  const name = basename(command);
  return HARNESSES.find((item) => item.id === command || item.command === name) ?? null;
}

function signedInLine(id: "codex" | "claude", method: string): string {
  if (id === "codex") {
    return method === "api-key"
      ? "Codex: signed in with an API key."
      : "Codex: signed in with ChatGPT.";
  }
  if (method === "claude.ai") return "Claude Code: signed in with claude.ai.";
  if (method === "api-key") return "Claude Code: signed in with an API key.";
  return "Claude Code: signed in.";
}

/** Codex and Claude Code both wait on the person to sign in, then check again. */
async function waitForSignIn(
  options: EnsureSetupOptions,
  id: "codex" | "claude",
  allowRetry: boolean,
): Promise<void> {
  const { ui } = options;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop
    const auth = await options.auth(id);
    if (auth.ok) {
      ui.status(signedInLine(id, auth.method));
      return;
    }

    ui.status(auth.message);
    if (!allowRetry || !options.isTTY) throw new Error(auth.message);
    // oxlint-disable-next-line no-await-in-loop
    await ui.pause("Press Enter to check again.");
  }
}

/** pi needs at least one provider signed in through pi before agents can run. */
async function readyPi(options: EnsureSetupOptions): Promise<void> {
  const { ui } = options;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop
    const providers = await options.providerAuth();
    ui.status(`Claude Code: ${providers.claude.ok ? "connected" : "not connected"}.`);
    ui.status(`Codex: ${providers.codex.ok ? "connected" : "not connected"}.`);
    if (providers.claude.ok || providers.codex.ok) return;
    ui.status(providers.claude.message);
    ui.status(providers.codex.message);
    // oxlint-disable-next-line no-await-in-loop
    await ui.pause("Sign in with pi, then press Enter to check again.");
  }
}

async function readyHarness(
  options: EnsureSetupOptions,
  harness: HarnessDetection,
  allowPrompt: boolean,
): Promise<HarnessDetection> {
  const { ui } = options;
  let chosen = harness;

  if (!chosen.installed) {
    if (!allowPrompt) throw new Error(manualInstall(chosen.id));
    if (!(await ui.confirm("Install " + chosen.label + " now?"))) {
      throw new Error(manualInstall(chosen.id));
    }
    ui.status("Installing " + chosen.label + "...");
    await options.install(chosen.id);
    chosen = (await options.detect()).find((item) => item.id === chosen.id) ?? chosen;
    if (!chosen.installed) throw new Error(manualInstall(chosen.id));
  }

  if (chosen.id === "codex" && !checkHarnessVersion(chosen.version)) {
    if (!allowPrompt) throw new Error(manualUpgrade());
    if (!(await ui.confirm("Upgrade Codex now?"))) throw new Error(manualUpgrade());
    ui.status("Upgrading Codex...");
    await options.install("codex");
    chosen = (await options.detect()).find((item) => item.id === "codex") ?? chosen;
    if (!checkHarnessVersion(chosen.version)) throw new Error(manualUpgrade());
  }

  if (chosen.id === "codex" || chosen.id === "claude") {
    await waitForSignIn(options, chosen.id, allowPrompt);
  }
  return chosen;
}

/**
 * First-run setup. It returns demo and existing-board defaults without asking,
 * and writes the machine file only after the chosen harness is ready.
 */
export async function ensureSetup(options: EnsureSetupOptions): Promise<SetupConfig> {
  const current = options.load();

  if (options.demo) {
    return {
      ...current,
      harness: "pi",
      model: "",
      modelChosen: true,
      completedAt: current.completedAt,
    };
  }

  // An existing board is not a reason to interrupt its owner. The setup
  // command passes force and skips this branch.
  if (options.existingBoard && !current.harness && !options.force) {
    return options.save({
      harness: "pi",
      model: "",
      modelChosen: false,
      completedAt: now(),
    });
  }

  const explicit = options.explicitHarness?.trim();
  if (explicit) {
    const known = knownHarness(explicit);
    if (!known) {
      if (!(await resolveHarnessCommand(explicit))) throw new Error(manualInstall(explicit));
      return options.save({
        harness: explicit,
        model: "",
        modelChosen: true,
        completedAt: now(),
      });
    }

    const found = (await options.detect()).find((item) => item.id === known.id);
    if (!found) throw new Error(manualInstall(known.id));
    const ready = await readyHarness(options, found, false);
    return options.save({
      harness: ready.id,
      model: "",
      modelChosen: true,
      completedAt: now(),
    });
  }

  if (current.harness && !options.force) return current;

  if (!options.isTTY) {
    const ids = HARNESSES.map((item) => item.id).join("|");
    throw new Error(`First run needs a terminal. Use --harness <${ids}> or ZELIO_HARNESS.`);
  }

  const { ui } = options;
  const detected = await options.detect();
  ui.status("Zelio setup");
  const picked = await ui.select(
    "Which harness runs the planner and agents?",
    detected.map((item) => ({
      label: item.label,
      hint: item.installed
        ? "installed (" + (item.version ?? "version unknown") + ")"
        : "not installed",
      value: item,
    })),
  );

  const harness = await readyHarness(options, picked, true);
  if (harness.id === "pi") await readyPi(options);

  const models = await ui.spinner("Loading models...", () => options.listModels(harness.id));
  let plannerModel = "";
  let developerModel = "";
  if (models.error || models.models.length === 0) {
    ui.status(models.error ?? "No models listed for " + harness.label + ". Using its default.");
  } else {
    const choices: Choice<string>[] = [
      { label: "Harness default", value: "" },
      ...models.models.map((id) => ({ label: id, value: id })),
    ];
    plannerModel = await ui.select("Planner model", choices);
    developerModel = await ui.select("Developer model", choices);
  }

  return options.save({
    harness: harness.id,
    plannerModel,
    developerModel,
    modelChosen: true,
    completedAt: now(),
  });
}
