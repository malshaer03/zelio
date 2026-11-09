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
    ask: async () => "",
    log: () => {},
    ...overrides,
  };
}

describe("terminal setup", () => {
  it("asks for a harness, installs a missing choice, checks auth and saves after ready", async () => {
    let installed = false;
    const order: string[] = [];
    const result = await ensureSetup(
      base({
        detect: async () => [pi(), codex(installed, installed ? "codex-cli 0.150.1" : null)],
        install: async () => {
          installed = true;
          order.push("install");
        },
        auth: async () => {
          order.push("auth");
          return ready;
        },
        ask: async (question) => {
          order.push(question);
          return question.toLowerCase().includes("install") ? "y" : "2";
        },
      }),
    );

    expect(result.harness).toBe("codex");
    expect(result.modelChosen).toBe(false);
    expect(order.some((line) => line.toLowerCase().includes("install"))).toBe(true);
    expect(order.indexOf("install")).toBeLessThan(order.indexOf("auth"));
  });

  it("blocks Codex when login status fails and retries until ready", async () => {
    let attempts = 0;
    const result = await ensureSetup(
      base({
        ask: async () => "2",
        auth: async () => {
          attempts += 1;
          return attempts === 1 ? { ok: false, message: "Run codex login" } : ready;
        },
      }),
    );

    expect(attempts).toBe(2);
    expect(result.harness).toBe("codex");
  });

  it("upgrades a Codex older than 0.150.0", async () => {
    let version = "codex-cli 0.140.0";
    const installs: string[] = [];
    const result = await ensureSetup(
      base({
        detect: async () => [pi(), codex(true, version)],
        install: async () => {
          installs.push("codex");
          version = "codex-cli 0.150.1";
        },
        auth: async () => ready,
        ask: async (question) => (question.includes("Upgrade") ? "y" : "2"),
      }),
    );

    expect(installs).toEqual(["codex"]);
    expect(result.harness).toBe("codex");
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

    expect(result.harness).toBe("codex");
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
