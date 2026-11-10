import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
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
const pi = (installed = true): HarnessDetection => ({
  id: "pi",
  label: "pi",
  command: "pi",
  installed,
  version: installed ? "1.4.0" : null,
});
const ready: HarnessAuth = { ok: true, method: "api-key" };
function base(overrides: Partial<Parameters<typeof ensureSetup>[0]> = {}) {
  return {
    isTTY: true,
    existingBoard: false,
    demo: false,
    load: emptySetup,
    save: (patch: Partial<SetupConfig>) => ({ ...emptySetup(), ...patch }),
    detect: async () => [pi()],
    install: async () => {},
    auth: async () => ready,
    providerAuth: async () => ({ claude: ready, codex: ready }),
    ask: async () => "",
    log: () => {},
    ...overrides,
  };
}

describe("terminal setup", () => {
  it("continues when either provider is connected", async () => {
    for (const providerAuth of [
      async () => ({ claude: ready, codex: { ok: false as const, message: "no" } }),
      async () => ({ claude: { ok: false as const, message: "no" }, codex: ready }),
    ]) {
      await expect(ensureSetup(base({ providerAuth }))).resolves.toMatchObject({
        harness: "pi",
        modelChosen: false,
      });
    }
  });
  it("rechecks providers and continues when a connection appears", async () => {
    let checks = 0;
    const result = await ensureSetup(
      base({
        providerAuth: async () =>
          ++checks === 1
            ? {
                claude: { ok: false, message: "sign in" },
                codex: { ok: false, message: "sign in" },
              }
            : { claude: ready, codex: { ok: false, message: "no" } },
        ask: async () => (checks === 1 ? "recheck" : "continue"),
      }),
    );
    expect(checks).toBe(2);
    expect(result.harness).toBe("pi");
  });
  it("does not save when continuation is blocked or cancelled", async () => {
    for (const action of ["continue", "cancel"]) {
      let saves = 0;
      await expect(
        ensureSetup(
          base({
            providerAuth: async () => ({
              claude: { ok: false, message: "sign in with pi" },
              codex: { ok: false, message: "sign in with pi" },
            }),
            ask: async () => action,
            save: (patch) => {
              saves++;
              return { ...emptySetup(), ...patch };
            },
          }),
        ),
      ).rejects.toThrow();
      expect(saves).toBe(0);
    }
  });
  it("installs pi, re-detects it, then saves", async () => {
    let installed = false;
    let saves = 0;
    const result = await ensureSetup(
      base({
        detect: async () => [pi(installed)],
        install: async () => {
          installed = true;
        },
        ask: async (question) => (question.startsWith("pi is not") ? "install" : "continue"),
        save: (patch) => {
          saves++;
          return { ...emptySetup(), ...patch };
        },
      }),
    );
    expect(result.harness).toBe("pi");
    expect(saves).toBe(1);
  });
  it("does not save if installation fails", async () => {
    let saves = 0;
    await expect(
      ensureSetup(
        base({
          detect: async () => [pi(false)],
          install: async () => {
            throw new Error("install failed");
          },
          ask: async () => "install",
          save: (patch) => {
            saves++;
            return { ...emptySetup(), ...patch };
          },
        }),
      ),
    ).rejects.toThrow("install failed");
    expect(saves).toBe(0);
  });
  it("enters the CLI setup path without raw input on non-TTY and stops before startup", () => {
    const root = mkdtempSync(join(tmpdir(), "zelio-cli-setup-"));
    try {
      const result = spawnSync(
        process.execPath,
        [join(process.cwd(), "dist/cli.js"), "--root", root],
        { encoding: "utf8", env: { ...process.env, HOME: root } },
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("First run needs a terminal");
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves demo, saved setup, existing board and non-TTY behavior", async () => {
    expect((await ensureSetup(base({ demo: true }))).modelChosen).toBe(true);
    expect(
      await ensureSetup(base({ load: () => ({ ...emptySetup(), harness: "pi" }) })),
    ).toMatchObject({ harness: "pi" });
    expect(await ensureSetup(base({ existingBoard: true }))).toMatchObject({
      harness: "pi",
      modelChosen: true,
    });
    await expect(ensureSetup(base({ isTTY: false }))).rejects.toThrow(/--harness/);
  });
});
