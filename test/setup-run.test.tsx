import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { HarnessDetection } from "../src/run/harnesses.js";
import { createInkUi } from "../src/setup/ink-ui.js";
import { runSetup } from "../src/setup/run.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeIo() {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => undefined,
    ref: () => undefined,
    unref: () => undefined,
  });
  const stdout = Object.assign(new PassThrough(), { isTTY: true, columns: 80, rows: 24 });
  const chunks: string[] = [];
  stdout.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
  return {
    stdin,
    stdout,
    output: () =>
      // oxlint-disable-next-line no-control-regex
      chunks.join("").replace(/\u001B\[[0-9;?]*[A-Za-z]/g, ""),
  };
}

const pi: HarnessDetection = {
  id: "pi",
  label: "pi",
  command: "pi",
  installed: true,
  version: "1.4.0",
};

describe("zelio setup mount path", () => {
  it("runs first-run setup through the real Ink UI without a harness picker", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zelio-setup-run-"));
    dirs.push(dir);
    const file = join(dir, "setup.json");
    const io = fakeIo();
    // A board whose developer row still pins an older pi model.
    mkdirSync(join(dir, ".zelio"));
    const boardPath = join(dir, ".zelio", "zelio.db");
    const board = new ZelioDb(boardPath);
    board.updateProfile("developer", {
      model: "openai/gpt-6-luna",
      harness: "pi",
      extraPrompt: "keep this",
    });
    board.close();

    const done = runSetup({
      root: dir,
      demo: false,
      force: true,
      isTTY: true,
      file,
      // CI sets `CI`, and Ink then renders only the last frame: force the live UI.
      createUi: () =>
        createInkUi({ stdin: io.stdin as never, stdout: io.stdout as never, interactive: true }),
      deps: {
        detect: async () => [pi],
        providerAuth: async () => ({
          claude: { ok: true, method: "api-key" },
          codex: { ok: true, method: "api-key" },
        }),
        listModels: async () => ({ models: ["gpt-6-astra", "gpt-6-luna"], error: null }),
      },
    });

    await expect(done).resolves.toMatchObject({
      harness: "pi",
      modelChosen: true,
    });

    const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(saved).toMatchObject({ harness: "pi", modelChosen: true });
    expect(io.output()).not.toContain("Planner model");
    expect(io.output()).not.toContain("Developer model");

    const after = new ZelioDb(boardPath);
    expect(after.getProfile("developer")).toMatchObject({
      model: "",
      harness: "",
      extraPrompt: "keep this",
    });
    after.close();
  });

  it("never claims the terminal when nothing needs to be asked", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zelio-setup-run-"));
    dirs.push(dir);
    const createUi = vi.fn(() => {
      throw new Error("the terminal should not be claimed");
    });

    await runSetup({
      root: dir,
      demo: true,
      force: false,
      isTTY: true,
      file: join(dir, "setup.json"),
      createUi,
    });
    expect(createUi).not.toHaveBeenCalled();
  });
});
