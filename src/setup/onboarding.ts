import { basename } from "node:path";

import {
  checkHarnessVersion,
  HARNESSES,
  resolveHarnessCommand,
  type HarnessAuth,
  type HarnessDetection,
  type PiProviderAuth,
} from "../run/harnesses.js";
import type { SetupConfig } from "./config.js";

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
  ask: (question: string) => Promise<string>;
  log: (line: string) => void;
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

async function waitForCodex(options: EnsureSetupOptions, allowRetry: boolean): Promise<void> {
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop
    const auth = await options.auth("codex");
    if (auth.ok) {
      options.log(
        auth.method === "api-key"
          ? "Codex: signed in with an API key."
          : "Codex: signed in with ChatGPT.",
      );
      return;
    }

    options.log(auth.message);
    if (!allowRetry || !options.isTTY) throw new Error(auth.message);
    // oxlint-disable-next-line no-await-in-loop
    await options.ask("Press Enter to check again.");
  }
}

async function readyPi(options: EnsureSetupOptions, harness: HarnessDetection): Promise<void> {
  let chosen = harness;
  for (;;) {
    if (!chosen.installed) {
      // oxlint-disable-next-line no-await-in-loop
      const action = (await options.ask("pi is not installed. Choose install or cancel."))
        .trim()
        .toLowerCase();
      if (["n", "no", "cancel", "q"].includes(action)) throw new Error(manualInstall("pi"));
      options.log("Installing pi...");
      try {
        // oxlint-disable-next-line no-await-in-loop
        await options.install("pi");
      } catch (error) {
        throw new Error(
          `${error instanceof Error ? error.message : "pi installation failed"}\n${manualInstall("pi")}`,
        );
      }
      // oxlint-disable-next-line no-await-in-loop
      chosen = (await options.detect()).find((item) => item.id === "pi") ?? chosen;
      if (!chosen.installed) throw new Error(manualInstall("pi"));
    }

    // oxlint-disable-next-line no-await-in-loop
    const providers = await options.providerAuth();
    options.log(`Claude Code: ${providers.claude.ok ? "connected" : "not connected"}.`);
    options.log(`Codex: ${providers.codex.ok ? "connected" : "not connected"}.`);
    const connected = providers.claude.ok || providers.codex.ok;
    if (!connected) {
      options.log(providers.claude.ok ? "Claude Code connected." : providers.claude.message);
      options.log(providers.codex.ok ? "Codex connected." : providers.codex.message);
    }
    // The menu is shown even when ready so users can inspect and explicitly continue.
    // oxlint-disable-next-line no-await-in-loop
    const action = (
      await options.ask(
        `pi ${chosen.version ?? "version unknown"}; Claude Code ${providers.claude.ok ? "connected" : "not connected"}; Codex ${providers.codex.ok ? "connected" : "not connected"}. Choose install, recheck, continue or cancel.`,
      )
    )
      .trim()
      .toLowerCase();
    if (action === "cancel" || action === "q") throw new Error("Setup cancelled.");
    if (action === "continue" || action === "c") {
      if (connected) return;
      throw new Error(
        "Neither provider is connected. Sign in with pi for Claude Code or Codex, then run zelio and recheck.",
      );
    }
    if (action === "install" || action === "i") {
      options.log("pi is already installed. No installation needed.");
    }
    if (
      !connected &&
      action !== "recheck" &&
      action !== "r" &&
      action !== "install" &&
      action !== "i" &&
      action !== ""
    )
      continue;
    if (connected && action === "") return;
  }
}

async function readyHarness(
  options: EnsureSetupOptions,
  harness: HarnessDetection,
  allowPrompt: boolean,
): Promise<HarnessDetection> {
  let chosen = harness;

  if (!chosen.installed) {
    if (!allowPrompt) throw new Error(manualInstall(chosen.id));
    const answer = (await options.ask("Install " + chosen.label + " now? [Y/n] "))
      .trim()
      .toLowerCase();
    if (answer === "n" || answer === "no") throw new Error(manualInstall(chosen.id));
    options.log("Installing " + chosen.label + "...");
    await options.install(chosen.id);
    chosen = (await options.detect()).find((item) => item.id === chosen.id) ?? chosen;
    if (!chosen.installed) throw new Error(manualInstall(chosen.id));
  }

  if (chosen.id === "codex" && !checkHarnessVersion(chosen.version)) {
    if (!allowPrompt) throw new Error(manualUpgrade());
    const answer = (await options.ask("Upgrade Codex now? [Y/n] ")).trim().toLowerCase();
    if (answer === "n" || answer === "no") throw new Error(manualUpgrade());
    options.log("Upgrading Codex...");
    await options.install("codex");
    chosen = (await options.detect()).find((item) => item.id === "codex") ?? chosen;
    if (!checkHarnessVersion(chosen.version)) throw new Error(manualUpgrade());
  }

  if (chosen.id === "codex") await waitForCodex(options, allowPrompt);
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
      modelChosen: true,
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
    throw new Error("First run needs a terminal. Use --harness <pi|codex> or ZELIO_HARNESS.");
  }

  const detected = await options.detect();
  const piHarness = detected.find((item) => item.id === "pi");
  if (!piHarness) throw new Error(manualInstall("pi"));
  options.log("Zelio setup");
  options.log("");
  options.log("pi runs the planner and agents.");
  options.log("");
  detected.forEach((item) => {
    const state = item.installed
      ? "installed (" + (item.version ?? "version unknown") + ")"
      : "not installed";
    options.log("  " + item.label.padEnd(5) + " " + state);
  });
  options.log("");

  await readyPi(options, piHarness);

  return options.save({
    harness: "pi",
    model: "",
    modelChosen: false,
    completedAt: now(),
  });
}
