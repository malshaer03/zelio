import { describe, expect, it } from "vitest";

import type { HarnessAuth, HarnessDetection } from "../src/run/harnesses.js";
import type { ModelList } from "../src/run/models.js";
import { ensureSetup, type Choice, type SetupUi } from "../src/setup/onboarding.js";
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

const claude = (installed = true): HarnessDetection => ({
  id: "claude",
  label: "Claude Code",
  command: "claude",
  installed,
  version: installed ? "2.1.311" : null,
});

const claudeNotSignedIn: HarnessAuth = {
  ok: false,
  message: "Claude Code is installed but not signed in. Run claude auth login.",
};

const ready: HarnessAuth = { ok: true, method: "api-key" };
const noModels: ModelList = { models: [], error: null };

interface Script {
  /** Answers to select calls, in order. Each is the value to return. */
  select?: unknown[];
  /** Answers to confirm calls, in order. Defaults to yes when exhausted. */
  confirm?: boolean[];
}

interface FakeUi extends SetupUi {
  selects: { title: string; choices: Choice<unknown>[] }[];
  confirms: string[];
  pauses: string[];
  statuses: string[];
  spinners: string[];
}

/** A scripted SetupUi. Select without a scripted answer fails the test. */
function fakeUi(script: Script = {}): FakeUi {
  const selectAnswers = [...(script.select ?? [])];
  const confirmAnswers = [...(script.confirm ?? [])];
  const ui: FakeUi = {
    selects: [],
    confirms: [],
    pauses: [],
    statuses: [],
    spinners: [],
    async select<T>(title: string, choices: Choice<T>[]): Promise<T> {
      ui.selects.push({ title, choices });
      if (selectAnswers.length === 0) throw new Error(`unexpected select: ${title}`);
      return selectAnswers.shift() as T;
    },
    async confirm(question: string): Promise<boolean> {
      ui.confirms.push(question);
      return confirmAnswers.shift() ?? true;
    },
    async pause(message: string): Promise<void> {
      ui.pauses.push(message);
    },
    status(line: string): void {
      ui.statuses.push(line);
    },
    async spinner<T>(label: string, work: () => Promise<T>): Promise<T> {
      ui.spinners.push(label);
      return work();
    },
  };
  return ui;
}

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
    listModels: async (): Promise<ModelList> => noModels,
    ui: fakeUi({ select: [pi()] }),
    ...overrides,
  };
}

describe("terminal setup", () => {
  it("installs pi before checking providers and continues when only Claude Code is ready", async () => {
    let installed = false;
    const order: string[] = [];
    const ui = fakeUi({ select: [{ ...pi(), installed: false }], confirm: [true] });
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
        ui,
      }),
    );

    expect(result).toMatchObject({ harness: "pi", modelChosen: true });
    expect(order).toEqual(["install:pi", "provider-auth"]);
    expect(ui.confirms).toEqual(["Install pi now?"]);
  });

  it("saves the harness the person picks", async () => {
    const ui = fakeUi({ select: [codex()] });
    const result = await ensureSetup(base({ ui }));

    expect(result).toMatchObject({ harness: "codex", modelChosen: true });
    expect(ui.selects[0]?.title).toBe("Which harness runs the planner and agents?");
    expect(ui.selects[0]?.choices.map((choice) => choice.hint)).toEqual([
      "installed (1.4.0)",
      "installed (codex-cli 0.150.1)",
    ]);
  });

  it("shows not installed as the hint for a missing harness", async () => {
    const ui = fakeUi({ select: [pi()] });
    await ensureSetup(base({ detect: async () => [pi(), codex(false)], ui }));

    expect(ui.selects[0]?.choices.map((choice) => choice.hint)).toEqual([
      "installed (1.4.0)",
      "not installed",
    ]);
  });

  it("completes setup after readying the harness without model prompts", async () => {
    const ui = fakeUi({ select: [pi()] });
    const listed: string[] = [];
    const result = await ensureSetup(
      base({
        listModels: async (command) => {
          listed.push(command);
          return { models: ["gpt-a", "gpt-b"], error: null };
        },
        ui,
      }),
    );

    expect(listed).toEqual([]);
    expect(ui.spinners).toEqual([]);
    expect(ui.selects.map((call) => call.title)).toEqual([
      "Which harness runs the planner and agents?",
    ]);
    expect(result).toMatchObject({
      harness: "pi",
      modelChosen: true,
    });
  });

  it("saves empty model strings when the person keeps the harness default", async () => {
    const ui = fakeUi({ select: [pi()] });
    const result = await ensureSetup(
      base({
        listModels: async () => ({ models: ["gpt-a"], error: null }),
        ui,
      }),
    );

    expect(result).toMatchObject({
      harness: "pi",
      plannerModel: "",
      developerModel: "",
      modelChosen: true,
    });
    expect(ui.selects).toHaveLength(1);
  });

  it("falls back to defaults without model selects when listing fails", async () => {
    const ui = fakeUi({ select: [pi()] });
    const result = await ensureSetup(
      base({
        listModels: async () => ({ models: [], error: "pi models timed out" }),
        ui,
      }),
    );

    expect(result).toMatchObject({
      harness: "pi",
      plannerModel: "",
      developerModel: "",
      modelChosen: true,
    });
    expect(ui.selects).toHaveLength(1);
  });

  it("continues when both providers are ready", async () => {
    const result = await ensureSetup(base());
    expect(result).toMatchObject({ harness: "pi", modelChosen: true });
  });

  it("continues when only Codex is ready and does not ask for a provider choice", async () => {
    const ui = fakeUi({ select: [pi()] });
    const result = await ensureSetup(
      base({
        providerAuth: async () => ({ claude: { ok: false, message: "not ready" }, codex: ready }),
        ui,
      }),
    );

    expect(result).toMatchObject({ harness: "pi", modelChosen: true });
    expect(ui.selects).toHaveLength(1);
    expect(ui.pauses).toEqual([]);
  });

  it("waits for a provider sign-in and retries without saving until one is ready", async () => {
    let attempts = 0;
    let saves = 0;
    const ui = fakeUi({ select: [pi()] });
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
        ui,
      }),
    );

    expect(attempts).toBe(2);
    expect(saves).toBe(1);
    expect(ui.statuses).toContain("Claude Code: not connected.");
    expect(ui.statuses).toContain("Codex: not connected.");
    expect(ui.pauses).toEqual(["Sign in with pi, then press Enter to check again."]);
    expect(result).toMatchObject({ harness: "pi", modelChosen: true });
  });

  it("saves claude as the harness when the person picks Claude Code", async () => {
    const ui = fakeUi({ select: [claude()] });
    const result = await ensureSetup(
      base({
        detect: async () => [pi(), codex(), claude()],
        ui,
      }),
    );

    expect(result).toMatchObject({ harness: "claude", modelChosen: true });
    expect(ui.selects[0]?.choices.map((choice) => choice.hint)).toEqual([
      "installed (1.4.0)",
      "installed (codex-cli 0.150.1)",
      "installed (2.1.311)",
    ]);
  });

  it("pauses on Claude Code sign-in and proceeds once the next check is ok", async () => {
    const checked: string[] = [];
    let attempts = 0;
    const ui = fakeUi({ select: [claude()] });
    const result = await ensureSetup(
      base({
        detect: async () => [pi(), codex(), claude()],
        auth: async (id) => {
          checked.push(id);
          attempts += 1;
          return attempts === 1 ? claudeNotSignedIn : ready;
        },
        ui,
      }),
    );

    expect(checked).toEqual(["claude", "claude"]);
    expect(ui.statuses).toContain(
      "Claude Code is installed but not signed in. Run claude auth login.",
    );
    expect(ui.pauses).toEqual(["Press Enter to check again."]);
    expect(result).toMatchObject({ harness: "claude", modelChosen: true });
  });

  it("throws the Claude Code sign-in message for an explicit harness that is not signed in", async () => {
    let saves = 0;
    const ui = fakeUi();
    await expect(
      ensureSetup(
        base({
          explicitHarness: "claude",
          detect: async () => [pi(), codex(), claude()],
          auth: async () => claudeNotSignedIn,
          save: (patch) => {
            saves += 1;
            return { ...emptySetup(), ...patch };
          },
          ui,
        }),
      ),
    ).rejects.toThrow("Claude Code is installed but not signed in. Run claude auth login.");
    expect(saves).toBe(0);
    expect(ui.pauses).toEqual([]);
  });

  it("accepts an explicit claude harness that is signed in", async () => {
    const result = await ensureSetup(
      base({
        explicitHarness: "claude",
        detect: async () => [pi(), codex(), claude()],
      }),
    );
    expect(result).toMatchObject({ harness: "claude", modelChosen: true });
  });

  it("does not install Claude Code when the install is declined", async () => {
    let installs = 0;
    const ui = fakeUi({ select: [claude(false)], confirm: [false] });
    await expect(
      ensureSetup(
        base({
          detect: async () => [pi(), codex(), claude(false)],
          install: async () => {
            installs += 1;
          },
          ui,
        }),
      ),
    ).rejects.toThrow(
      /Install Claude Code manually:\n {2}npm install -g @anthropic-ai\/claude-code/,
    );
    expect(ui.confirms).toEqual(["Install Claude Code now?"]);
    expect(installs).toBe(0);
  });

  it("retries Codex sign-in through a pause until it succeeds", async () => {
    let attempts = 0;
    const ui = fakeUi({ select: [codex()] });
    const result = await ensureSetup(
      base({
        auth: async () => {
          attempts += 1;
          return attempts === 1 ? { ok: false, message: "Run codex login" } : ready;
        },
        ui,
      }),
    );

    expect(attempts).toBe(2);
    expect(ui.pauses).toEqual(["Press Enter to check again."]);
    expect(ui.statuses).toContain("Run codex login");
    expect(result).toMatchObject({ harness: "codex", modelChosen: true });
  });

  it("does not check providers or save when pi installation is declined", async () => {
    let authChecks = 0;
    let saves = 0;
    const ui = fakeUi({ select: [{ ...pi(), installed: false }], confirm: [false] });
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
          ui,
        }),
      ),
    ).rejects.toThrow(/Install pi manually/);
    expect(authChecks).toBe(0);
    expect(saves).toBe(0);
    expect(ui.selects).toHaveLength(1);
  });

  it("does not check providers or save when pi installation fails", async () => {
    let authChecks = 0;
    let saves = 0;
    const ui = fakeUi({ select: [{ ...pi(), installed: false }], confirm: [true] });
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
          ui,
        }),
      ),
    ).rejects.toThrow("install failed");
    expect(authChecks).toBe(0);
    expect(saves).toBe(0);
  });

  it("skips the picker for a non-interactive existing board and writes pi without a model choice", async () => {
    const saved: Partial<SetupConfig>[] = [];
    const ui = fakeUi();
    const result = await ensureSetup(
      base({
        existingBoard: true,
        isTTY: false,
        save: (patch) => {
          saved.push(patch);
          return { ...emptySetup(), ...patch };
        },
        ui,
      }),
    );

    expect(result).toMatchObject({ harness: "pi", model: "", modelChosen: false });
    expect(saved).toHaveLength(1);
    expect(ui.selects).toEqual([]);
  });

  it("shows the picker for an existing board on an interactive run with no harness chosen yet", async () => {
    const saved: Partial<SetupConfig>[] = [];
    const ui = fakeUi({ select: [codex()] });
    const result = await ensureSetup(
      base({
        existingBoard: true,
        save: (patch) => {
          saved.push(patch);
          return { ...emptySetup(), ...patch };
        },
        ui,
      }),
    );

    expect(ui.selects).toHaveLength(1);
    expect(result).toMatchObject({ harness: "codex", modelChosen: true });
    expect(saved).toHaveLength(1);
  });

  it("forces the picker on an existing board when zelio setup asks it to", async () => {
    const ui = fakeUi({ select: [codex()] });
    const result = await ensureSetup(
      base({
        existingBoard: true,
        force: true,
        load: () => ({ ...emptySetup(), harness: "pi", modelChosen: true }),
        ui,
      }),
    );

    expect(ui.selects).toHaveLength(1);
    expect(result).toMatchObject({ harness: "codex", modelChosen: true });
  });

  it("refuses a non-TTY first run without an explicit harness and lists the harness ids", async () => {
    await expect(ensureSetup(base({ isTTY: false }))).rejects.toThrow(
      "Use --harness <pi|codex|claude> or ZELIO_HARNESS.",
    );
  });

  it("refuses an explicit harness that is missing instead of installing it", async () => {
    const ui = fakeUi();
    await expect(
      ensureSetup(
        base({
          explicitHarness: "codex",
          detect: async () => [pi(), codex(false)],
          ui,
        }),
      ),
    ).rejects.toThrow(/npm install -g @openai\/codex/);
    expect(ui.confirms).toEqual([]);
  });

  it("explicit harness never touches the ui", async () => {
    const ui = fakeUi();
    const result = await ensureSetup(base({ explicitHarness: "pi", ui }));

    expect(result).toMatchObject({ harness: "pi", modelChosen: true });
    expect(ui.selects).toEqual([]);
    expect(ui.confirms).toEqual([]);
    expect(ui.pauses).toEqual([]);
    expect(ui.statuses).toEqual([]);
    expect(ui.spinners).toEqual([]);
  });
});
