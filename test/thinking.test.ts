import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import { PROFILES, profileFor } from "../src/run/profiles.js";
import {
  capThinking,
  parseThinkingLevel,
  resolveThinkingLevel,
  thinkingArgs,
} from "../src/run/thinking.js";

describe("thinking levels", () => {
  it("caps a level at the lower of the two, and never raises one", () => {
    expect(capThinking("high", "medium")).toBe("medium");
    expect(capThinking("medium", "medium")).toBe("medium");
    expect(capThinking("low", "medium")).toBe("low");
    expect(capThinking("max", "medium")).toBe("medium");
  });

  it("parses pi's levels and rejects anything else", () => {
    expect(parseThinkingLevel("low")).toBe("low");
    expect(parseThinkingLevel(" HIGH ")).toBe("high");
    expect(parseThinkingLevel("max")).toBe("max");
    expect(parseThinkingLevel("mid")).toBeUndefined();
    expect(parseThinkingLevel("")).toBeUndefined();
    expect(parseThinkingLevel(undefined)).toBeUndefined();
  });

  it("uses the fallback only when nothing is configured", () => {
    expect(resolveThinkingLevel(undefined, "ZELIO_AGENT_THINKING", "low")).toBe("low");
    expect(resolveThinkingLevel("high", "ZELIO_AGENT_THINKING", "low")).toBe("high");
    expect(() => resolveThinkingLevel("mid", "ZELIO_AGENT_THINKING", "low")).toThrow(
      /ZELIO_AGENT_THINKING must be one of/,
    );
  });

  it("builds the pi flag only when a level is set", () => {
    expect(thinkingArgs(undefined)).toEqual([]);
    expect(thinkingArgs("low")).toEqual(["--thinking", "low"]);
  });

  it("passes a spawn-level thinking choice to pi", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zelio-thinking-"));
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
      const run = runtime.spawn(dir, "do the ticket", { thinking: "low" });
      // oxlint-disable-next-line no-await-in-loop
      for await (const event of run.events) {
        if (event.type === "exit") break;
      }
      const args = JSON.parse(readFileSync(argsFile, "utf8")) as string[];
      expect(args.slice(-2)).toEqual(["--thinking", "low"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("profile thinking", () => {
  it("runs the developer low and the reviewer high", () => {
    expect(PROFILES.developer.thinking).toBe("low");
    expect(PROFILES.reviewer.thinking).toBe("high");
    expect(profileFor("developer").thinking).toBe("low");
    expect(profileFor("reviewer").thinking).toBe("high");
  });

  it("falls back to the developer profile for an unknown name", () => {
    expect(profileFor("ghost")).toBe(PROFILES.developer);
    expect(profileFor(null)).toBe(PROFILES.developer);
  });
});
