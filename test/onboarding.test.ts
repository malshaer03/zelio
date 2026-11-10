import { describe, expect, it } from "vitest";

import type { HarnessAuth, HarnessDetection } from "../src/run/harnesses.js";
import { ensureSetup } from "../src/setup/onboarding.js";
import type { SetupConfig } from "../src/setup/config.js";

const emptySetup = (): SetupConfig => ({
  version: 1,
  harness: "",
  model: "",
  plannerModel: "",
  developerModel: "",
  modelChosen: false,
  completedAt: null,
});

const pi = (): HarnessDetection => ({
  id: "pi",
  label: "pi",
  command: "pi",
  installed: true,
  version: "1.4.0",
});

const codex = (
  installed = true,
  version: string | null = "codex-cli 0.150.1",
): HarnessDetection => ({
  id: "codex",
  label: "Codex",
  command: "codex",
  installed,
  version: installed ? version : null,
});

const ready: HarnessAuth = { ok: true, method: "api-key" };

function base(overrides: Partial<Parameters<typeof ensureSetup>[0]> = {}) {
  return {
    isTTY: true,
    existingBoard: false,
    demo: false,
    load: emptySetup,
    save: (patch: Partial<SetupConfig>): SetupConfig => ({ ...emptySetup(), ...patch }),
    detect: async () => [pi(), codex()],
    install: async () => {},
    auth: async () => ready,
    providerAuth: async () => ({ claude: ready, codex: ready }),
    ask: async () => "",
    log: () => {},
    ...overrides,
  };
}

describe("terminal setup", () => {
  it("installs pi before checking providers and continues when only Claude Code is ready", async () => {
    let installed = false;
    const order: string[] = [];
    const result = await ensureSetup(
      base({
        detect: async () => [installed ? pi() : { ...pi(), installed: false }, codex()],
        install: async (id) => {
          order.push(`install:${id}`);
          installed = true;
        },
        providerAuth: async () => {
          order.push("provider-auth");
          return { claude: ready, codex: { ok: false, message: "not ready" } };
        },
        ask: async () => "y",
      }),
    );

    expect(result).toMatchObject({ harness: "pi", modelChosen: false });
    expect(order).toEqual(["install:pi", "provider-auth"]);
  });

  it("continues when both providers are ready", async () => {
    const result = await ensureSetup(base());
    expect(result).toMatchObject({ harness: "pi", modelChosen: false });
  });

  it("continues when only Codex is ready and does not ask for a provider choice", async () => {
    const questions: string[] = [];
    const result = await ensureSetup(
      base({
        providerAuth: async () => ({ claude: { ok: false, message: "not ready" }, codex: ready }),
        ask: async (question) => {
          questions.push(question);
          return "";
        },
      }),
    );

    expect(result).toMatchObject({ harness: "pi", modelChosen: false });
    expect(questions).toEqual([]);
  });

  it("waits for a provider sign-in and retries without saving until one is ready", async () => {
    let attempts = 0;
    let saves = 0;
    const logs: string[] = [];
    const result = await ensureSetup(
      base({
        providerAuth: async () => {
          attempts += 1;
          return attempts === 1
            ? {
                claude: { ok: false, message: "Run pi auth check for Claude" },
                codex: { ok: false, message: "Run pi auth check for Codex" },
              }
            : { claude: ready, codex: { ok: false, message: "not ready" } };
        },
        save: (patch) => {
          saves += 1;
          return { ...emptySetup(), ...patch };
        },
        log: (line) => logs.push(line),
        ask: async () => "",
      }),
    );

    expect(attempts).toBe(2);
    expect(saves).toBe(1);
    expect(logs).toContain("Claude Code: not connected.");
    expect(logs).toContain("Codex: not connected.");
    expect(result).toMatchObject({ harness: "pi", modelChosen: false });
  });

  it("does not check providers or save when pi installation is declined", async () => {
    let authChecks = 0;
    let saves = 0;
    await expect(
      ensureSetup(
        base({
          detect: async () => [{ ...pi(), installed: false }, codex()],
          providerAuth: async () => {
            authChecks += 1;
            return { claude: ready, codex: ready };
          },
          save: (patch) => {
            saves += 1;
            return { ...emptySetup(), ...patch };
          },
          ask: async () => "n",
        }),
      ),
    ).rejects.toThrow(/Install pi manually/);
    expect(authChecks).toBe(0);
    expect(saves).toBe(0);
  });

  it("does not check providers or save when pi installation fails", async () => {
    let authChecks = 0;
    let saves = 0;
    await expect(
      ensureSetup(
        base({
          detect: async () => [{ ...pi(), installed: false }, codex()],
          install: async () => {
            throw new Error("install failed");
          },
          providerAuth: async () => {
            authChecks += 1;
            return { claude: ready, codex: ready };
          },
          save: (patch) => {
            saves += 1;
            return { ...emptySetup(), ...patch };
          },
          ask: async () => "y",
        }),
      ),
    ).rejects.toThrow("install failed");
    expect(authChecks).toBe(0);
    expect(saves).toBe(0);
  });

  it("skips the wizard for an existing board and writes pi", async () => {
    const saved: Partial<SetupConfig>[] = [];
    const result = await ensureSetup(
      base({
        existingBoard: true,
        save: (patch) => {
          saved.push(patch);
          return { ...emptySetup(), ...patch };
        },
      }),
    );

    expect(result).toMatchObject({ harness: "pi", modelChosen: true });
    expect(saved).toHaveLength(1);
  });

  it("forces the picker on an existing board when zelio setup asks it to", async () => {
    const result = await ensureSetup(
      base({
        existingBoard: true,
        force: true,
        ask: async () => "2",
      }),
    );

    expect(result.harness).toBe("pi");
  });

  it("refuses a non-TTY first run without an explicit harness", async () => {
    await expect(ensureSetup(base({ isTTY: false }))).rejects.toThrow(/--harness/);
  });

  it("refuses an explicit harness that is missing instead of installing it", async () => {
    await expect(
      ensureSetup(
        base({
          explicitHarness: "codex",
          detect: async () => [pi(), codex(false)],
        }),
      ),
    ).rejects.toThrow(/npm install -g @openai\/codex/);
  });
});
