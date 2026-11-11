import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  checkHarnessAuth,
  checkPiProviderAuth,
  detectHarnesses,
  installHarness,
  listHarnessModels,
} from "../run/harnesses.js";
import { ZelioDb } from "../db/db.js";
import { defaultSetupPath, loadSetup, saveSetup, type SetupConfig } from "./config.js";
import { createInkUi } from "./ink-ui.js";
import { ensureSetup, type EnsureSetupOptions, type SetupUi } from "./onboarding.js";

export interface RunSetupOptions {
  root: string;
  demo: boolean;
  explicitHarness?: string;
  force: boolean;
  /** Tests inject a terminal; the CLI leaves it unset and gets Ink. */
  createUi?: () => SetupUi & { close(): void | Promise<void> };
  isTTY?: boolean;
  file?: string;
  deps?: Partial<
    Pick<
      EnsureSetupOptions,
      "detect" | "install" | "auth" | "providerAuth" | "listModels" | "load" | "save"
    >
  >;
}

/**
 * The terminal is claimed on the first question, not up front: a demo board, an
 * explicit --harness or a finished setup never asks anything, and mounting Ink
 * for them would hold stdin for nothing.
 */
function lazyUi(
  create: () => SetupUi & { close(): void | Promise<void> },
): SetupUi & { close(): void | Promise<void> } {
  let ui: (SetupUi & { close(): void | Promise<void> }) | null = null;
  const get = () => (ui ??= create());
  return {
    select: (title, choices) => get().select(title, choices),
    confirm: (question, defaultYes) => get().confirm(question, defaultYes),
    pause: (message) => get().pause(message),
    status: (line) => get().status(line),
    spinner: (label, work) => get().spinner(label, work),
    close: async () => {
      await ui?.close();
    },
  };
}

/**
 * The terminal setup is deliberately before login: the browser login tab is a
 * distraction while a harness is installing or waiting for a sign-in check.
 */
export async function runSetup(options: RunSetupOptions): Promise<SetupConfig> {
  const file = options.file ?? defaultSetupPath();
  const boardDb = join(options.root, ".zelio", "zelio.db");
  const ui = lazyUi(options.createUi ?? (() => createInkUi()));
  try {
    const setup = await ensureSetup({
      isTTY: options.isTTY ?? Boolean(process.stdin.isTTY),
      existingBoard: existsSync(boardDb),
      demo: options.demo,
      explicitHarness: options.explicitHarness,
      force: options.force,
      load: () => loadSetup(file),
      save: (patch) => saveSetup(patch, file),
      detect: () => detectHarnesses(),
      install: installHarness,
      auth: (id) => checkHarnessAuth(id),
      providerAuth: () => checkPiProviderAuth(),
      listModels: (command) => listHarnessModels(command),
      ...options.deps,
      ui,
    });
    // `zelio setup` is the terminal twin of the web setup save: a profile row
    // that pinned the old harness or model would otherwise outrank the choice
    // just made, and the board would keep running and showing the old model.
    if (options.force && existsSync(boardDb)) {
      const db = new ZelioDb(boardDb);
      try {
        db.clearProfileRuntimeOverrides();
      } finally {
        db.close();
      }
    }
    return setup;
  } finally {
    await ui.close();
  }
}
