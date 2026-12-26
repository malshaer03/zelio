import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import { parsePiListPackages, piPackageExtensionArgs } from "../src/run/pi-packages.js";
import { PiPlannerSession } from "../src/orchestrator/pi-session.js";

const roots: string[] = [];
function root() {
  const path = mkdtempSync(join(tmpdir(), "zelio-pi-packages-"));
  roots.push(path);
  return path;
}
afterEach(() => roots.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })));

/** What `pi list --no-approve` prints with personal and project packages. */
const LIST_OUTPUT = [
  "User packages:",
  "  npm:pi-subagents",
  "    /home/u/.pi/agent/npm/node_modules/pi-subagents",
  "  git:github.com/Kilo-Org/kilo-pi-provider",
  "    /home/u/.pi/agent/git/github.com/Kilo-Org/kilo-pi-provider",
  "",
  "Project packages:",
  "  npm:ticket-repo-extension",
  "    /repo/.pi/packages/ticket-repo-extension",
].join("\n");

/** A harness that records its argv and exits, like the developer tests use. */
function fakeHarness(cwd: string): { command: string; argv: () => string[] } {
  const argsFile = join(cwd, "argv.txt");
  const command = join(cwd, "fake-pi");
  writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nexit 0\n`);
  chmodSync(command, 0o755);
  return { command, argv: () => readFileSync(argsFile, "utf8").trim().split("\n") };
}

describe("personal pi packages", () => {
  it("reads installed directories from the user section only", () => {
    expect(parsePiListPackages(LIST_OUTPUT)).toEqual([
      "/home/u/.pi/agent/npm/node_modules/pi-subagents",
      "/home/u/.pi/agent/git/github.com/Kilo-Org/kilo-pi-provider",
    ]);
  });

  it("reads nothing when pi lists no packages", () => {
    expect(parsePiListPackages("")).toEqual([]);
    expect(parsePiListPackages("No packages installed.\n")).toEqual([]);
  });

  it("builds -e args only for directories that exist", () => {
    const args = piPackageExtensionArgs("fake-pi-packages-exists", {
      list: () => LIST_OUTPUT,
      exists: (dir) => dir.endsWith("kilo-pi-provider"),
      agentDir: () => "/nonexistent-agent",
    });
    expect(args).toEqual(["-e", "/home/u/.pi/agent/git/github.com/Kilo-Org/kilo-pi-provider"]);
  });

  it("also loads personal extension files, whose hooks providers depend on", () => {
    const args = piPackageExtensionArgs("fake-pi-personal-extensions", {
      list: () => LIST_OUTPUT,
      exists: () => true,
      agentDir: () => "/home/u/.pi/agent",
      readDir: () => ["commandcode-session.ts", "notes.txt", "plan-mode"],
    });
    expect(args).toContain("-e");
    expect(args).toContain("/home/u/.pi/agent/extensions/commandcode-session.ts");
    expect(args.some((arg) => arg.endsWith("notes.txt"))).toBe(false);
    expect(args.some((arg) => arg.endsWith("plan-mode"))).toBe(false);
  });

  it("ignores a harness that cannot list its packages", () => {
    const args = piPackageExtensionArgs("fake-pi-packages-broken", {
      list: () => {
        throw new Error("unknown command");
      },
    });
    expect(args).toEqual([]);
  });

  it("keeps packages loaded in the developer run argv", async () => {
    const cwd = root();
    const { command, argv } = fakeHarness(cwd);
    const run = new PiRpcRuntime({
      command,
      packageExtensionArgs: ["-e", "/pi/packages/kilo-pi-provider"],
    }).spawn(cwd, "prompt", { model: "kilo/kilo-auto/balanced" });
    for await (const event of run.events) {
      if (event.type === "exit") break;
    }
    const args = argv();
    expect(args).toContain("--no-extensions");
    expect(args[args.indexOf("-e") + 1]).toBe("/pi/packages/kilo-pi-provider");
    expect(args[args.indexOf("--model") + 1]).toBe("kilo/kilo-auto/balanced");
  });

  it("keeps packages loaded in the planner argv", async () => {
    const cwd = root();
    const { command, argv } = fakeHarness(cwd);
    const session = new PiPlannerSession({
      cwd,
      command,
      systemPrompt: "plan",
      prompt: "what changed?",
      id: "plan-1",
      timeoutMs: 10_000,
      model: "kilo/kilo-auto/balanced",
      packageExtensionArgs: ["-e", "/pi/packages/kilo-pi-provider"],
    });
    for await (const event of session.events) {
      if (event.type === "exit") break;
    }
    const args = argv();
    expect(args).toContain("--no-extensions");
    expect(args[args.indexOf("-e") + 1]).toBe("/pi/packages/kilo-pi-provider");
    expect(args[args.indexOf("--model") + 1]).toBe("kilo/kilo-auto/balanced");
  });
});
