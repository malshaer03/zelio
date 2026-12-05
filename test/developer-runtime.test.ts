import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Ticket } from "../src/db/db.js";
import { buildDeveloperContextPack } from "../src/run/context.js";
import { phaseForTool } from "../src/run/phases.js";
import { CODING_AGENT_PROMPT, VERIFIED_CODING_AGENT_PROMPT } from "../src/run/prompt.js";
import { DEVELOPER_TOOLS, PiRpcRuntime } from "../src/run/pi-rpc.js";

const roots: string[] = [];
function root() {
  const path = mkdtempSync(join(tmpdir(), "zelio-context-"));
  roots.push(path);
  return path;
}
afterEach(() => roots.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })));

const ticket = (likely_files: string[]): Ticket => ({
  id: "T-1",
  title: "Routine change",
  goal: "Change a thing",
  out_of_scope: "Other things",
  acceptance: "Tests pass",
  likely_files,
  attachments: [],
  verify: [],
  state: "in_progress",
  profile: "developer",
  thinking: null,
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  quick: false,
  prepare_error: null,
  pr_url: null,
  created_at: "",
  updated_at: "",
  confirmed_at: null,
});

describe("developer runtime support", () => {
  it("builds a bounded HEAD-stamped pack from only the supplied worktree", () => {
    const worktree = root();
    execFileSync("git", ["init", "--initial-branch=feature/context", worktree]);
    execFileSync("git", ["-C", worktree, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", worktree, "config", "user.email", "test@example.com"]);
    mkdirSync(join(worktree, "src"));
    writeFileSync(join(worktree, "src/example.ts"), "export const value = 1;".repeat(200));
    writeFileSync(
      join(worktree, "package.json"),
      JSON.stringify({ scripts: { check: "pnpm check" } }),
    );
    execFileSync("git", ["-C", worktree, "add", "src/example.ts", "package.json"]);
    execFileSync("git", ["-C", worktree, "commit", "-m", "seed"]);
    writeFileSync(join(worktree, "src/example.ts"), "working tree change".repeat(200));
    const head = execFileSync("git", ["-C", worktree, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    const pack = buildDeveloperContextPack(
      worktree,
      ticket(["src/example.ts", "../other-worktree/secret"]),
    );
    expect(pack).toContain(`HEAD: ${head}`);
    expect(pack).toContain("Branch: feature/context");
    expect(pack).toContain("Git status: M src/example.ts");
    expect(pack).toContain("pnpm check");
    expect(pack).not.toContain("secret");
    expect(pack.length).toBeLessThanOrEqual(12_000);
    expect(pack).toContain("excerpt truncated");

    execFileSync("git", ["-C", worktree, "checkout", "--detach", "HEAD"]);
    const detachedPack = buildDeveloperContextPack(worktree, ticket([]));
    expect(detachedPack).toContain("Branch: (detached or unborn HEAD)");
  });

  it("documents efficient execution and explicitly selects read/search tools", () => {
    expect(CODING_AGENT_PROMPT).toContain("Put independent tool calls in one turn.");
    expect(CODING_AGENT_PROMPT).toContain("Do not reread a file");
    expect(CODING_AGENT_PROMPT).toContain("If the ticket includes a planner handoff");
    expect(VERIFIED_CODING_AGENT_PROMPT).toContain("If the ticket includes a planner handoff");
    expect(CODING_AGENT_PROMPT).toContain("Acceptance is the contract for behaviour");
    expect(CODING_AGENT_PROMPT).toContain("## The smallest change that works");
    expect(VERIFIED_CODING_AGENT_PROMPT).toContain("## The smallest change that works");
    expect(VERIFIED_CODING_AGENT_PROMPT).toContain("the language's standard library");
    expect(VERIFIED_CODING_AGENT_PROMPT).toContain("a write of the same value is still a write");
    for (const prompt of [CODING_AGENT_PROMPT, VERIFIED_CODING_AGENT_PROMPT]) {
      expect(prompt).toContain("Finish what your change breaks");
      expect(prompt).toContain("shortcut: <the limit>, <when to upgrade>");
      expect(prompt).toContain("## Fixing a bug");
      expect(prompt).toContain("The cause must explain when the bug does not happen");
    }
    expect(CODING_AGENT_PROMPT).toContain("## Prove it before you report it");
    expect(CODING_AGENT_PROMPT).toContain("## Report what happened");
    expect(CODING_AGENT_PROMPT).toContain("A clause with no observed evidence is not done");
    expect(CODING_AGENT_PROMPT).toContain("git add <the files you changed>");
    expect(CODING_AGENT_PROMPT).toContain("Stage files by path");
    expect(CODING_AGENT_PROMPT).toContain("## Destructive changes");
    expect(CODING_AGENT_PROMPT).toContain("Never switch branches.");
    expect(DEVELOPER_TOOLS).toEqual(["read", "bash", "edit", "write", "grep", "find", "ls"]);
  });

  it("authorizes necessary supporting changes without weakening ticket boundaries", () => {
    expect(CODING_AGENT_PROMPT).toContain("ticket authorizes necessary supporting changes");
    expect(CODING_AGENT_PROMPT).toContain("build configuration, dependencies, and tests");
    expect(CODING_AGENT_PROMPT).toContain("Respect explicit exclusions and board safety rules");
    expect(CODING_AGENT_PROMPT).toContain("failures require investigation and focused fixes");
    expect(CODING_AGENT_PROMPT).toContain("has material product or architectural consequences");
  });

  it("ties completion claims to observed checks, publishing results, and controller-owned reporting", () => {
    expect(CODING_AGENT_PROMPT).toContain(
      "A local commit proves only that the commit exists locally, not that a push or pull request exists",
    );
    expect(CODING_AGENT_PROMPT).toContain(
      "The agent/harness process exit, even code 0, does not prove a verification command passed",
    );
    expect(CODING_AGENT_PROMPT).toContain(
      "Missing status or exhausted retries show only that no status was reported",
    );
    expect(CODING_AGENT_PROMPT).toContain("Use report_result");
    expect(CODING_AGENT_PROMPT).toContain("writes the human-readable done/blocker report");
    expect(CODING_AGENT_PROMPT).toContain("zelio ticket report");
    expect(CODING_AGENT_PROMPT).not.toContain("curl -");
    expect(CODING_AGENT_PROMPT).toContain("remaining_assurance");
    expect(CODING_AGENT_PROMPT).toContain("passing tests is not a proof of security");
  });

  it("passes the explicit tool allowlist in PiRpcRuntime spawn argv", async () => {
    const cwd = root();
    const argsFile = join(cwd, "argv.txt");
    const harness = join(cwd, "fake-pi");
    writeFileSync(harness, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nexit 0\n`);
    chmodSync(harness, 0o755);
    const run = new PiRpcRuntime({ command: harness }).spawn(cwd, "prompt");
    for await (const event of run.events) {
      if (event.type === "exit") break;
    }
    const args = readFileSync(argsFile, "utf8").trim().split("\n");
    expect(args).not.toContain("--extension");
    const toolsIndex = args.indexOf("--tools");
    expect(toolsIndex).toBeGreaterThanOrEqual(0);
    expect(args[toolsIndex + 1]).toBe(DEVELOPER_TOOLS.join(","));
  });

  it("loads the shell guard extension only when the run asks for it", async () => {
    const cwd = root();
    const argsFile = join(cwd, "argv.txt");
    const harness = join(cwd, "fake-pi");
    writeFileSync(harness, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nexit 0\n`);
    chmodSync(harness, 0o755);
    const run = new PiRpcRuntime({ command: harness }).spawn(cwd, "prompt", {
      shellGuard: true,
      reporting: true,
    });
    for await (const event of run.events) {
      if (event.type === "exit") break;
    }
    const args = readFileSync(argsFile, "utf8").trim().split("\n");
    const extensionIndex = args.indexOf("--extension");
    expect(extensionIndex).toBeGreaterThanOrEqual(0);
    expect(args[extensionIndex + 1]).toMatch(/bash-guard\.js$/);
    expect(args.filter((arg) => arg.endsWith("result-tool.js"))).toHaveLength(1);
    expect(args).toContain("--no-context-files");
    expect(args[args.indexOf("--tools") + 1]).toBe([...DEVELOPER_TOOLS, "report_result"].join(","));
  });

  it("tracks inspect, implement, validate, finish, and reopens implementation on failed validation", () => {
    expect(phaseForTool("inspect", "read", {})).toBe("inspect");
    expect(phaseForTool("inspect", "edit", {})).toBe("implement");
    expect(phaseForTool("implement", "bash", { command: "pnpm test test/foo.test.ts" })).toBe(
      "validate",
    );
    expect(phaseForTool("validate", "", {}, true)).toBe("implement");
    expect(phaseForTool("validate", "bash", { command: "git commit -m 'fix: thing'" })).toBe(
      "finish",
    );
  });
});
