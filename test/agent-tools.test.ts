import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import { CODING_AGENT_PROMPT } from "../src/run/prompt.js";

/**
 * The ticket harness is a pi process with a fixed argv. Nothing else in the
 * suite reads that argv, so these two facts — which tools a run is allowed and
 * what the prompt says to do with them — are checked against a harness that
 * records what it was called with.
 */
async function spawnArgs(options: Parameters<PiRpcRuntime["spawn"]>[2] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "zelio-tools-"));
  const argsFile = join(dir, "args.json");
  const harness = join(dir, "harness.mjs");
  writeFileSync(
    harness,
    `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write(JSON.stringify({ type: "agent_settled" }) + "\\n");
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
`,
  );
  chmodSync(harness, 0o755);
  try {
    const runtime = new PiRpcRuntime({ command: harness, timeoutMs: 20_000 });
    const run = runtime.spawn(dir, "do the ticket", options);
    for await (const event of run.events) {
      if (event.type === "exit") break;
    }
    return JSON.parse(readFileSync(argsFile, "utf8")) as string[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the ticket agent's toolset", () => {
  it("allows the search tools instead of inheriting the machine's pi settings", async () => {
    const args = await spawnArgs();
    const at = args.indexOf("--tools");
    expect(at).toBeGreaterThan(-1);
    expect(args[at + 1]?.split(",").toSorted()).toEqual(
      ["bash", "edit", "find", "grep", "ls", "read", "write"].toSorted(),
    );
  });

  it("keeps git, the package manager and the zelio CLI reachable through bash", async () => {
    const args = await spawnArgs();
    expect(args[args.indexOf("--tools") + 1]?.split(",")).toContain("bash");
  });
});

describe("the ticket prompt's tool rules", () => {
  it("sends searches to the search tools, not to the shell", () => {
    expect(CODING_AGENT_PROMPT).toMatch(/`grep` (?:or|and) `find`/);
    expect(CODING_AGENT_PROMPT).toMatch(/instead of running the equivalent command/);
  });

  it("asks for one edit call with every hunk of a file", () => {
    expect(CODING_AGENT_PROMPT).toMatch(/one `edit` call/);
  });

  it("asks for independent calls in one turn, because they run in parallel", () => {
    expect(CODING_AGENT_PROMPT).toMatch(/parallel/);
    expect(CODING_AGENT_PROMPT).toMatch(/one turn/);
  });

  it("says an applied edit needs no confirmation read", () => {
    expect(CODING_AGENT_PROMPT).toMatch(/re-read/i);
  });
});

describe("the repository's own instructions", () => {
  it("are read once: the prompt carries them, so the harness must not add a copy", async () => {
    const args = await spawnArgs();
    expect(args).toContain("--no-context-files");
  });
});
