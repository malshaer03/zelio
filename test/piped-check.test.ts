import { describe, expect, it } from "vitest";

import { pipedEvidence, summaryOutcome, unpipedCommand } from "../src/run/piped-check.js";

const PASS = " Test Files  1 passed (1)\n      Tests  44 passed (44)\n   Duration  96.1s\n";
const FAIL = " Test Files  1 failed (1)\n      Tests  1 failed | 43 passed (44)\n";

describe("unpipedCommand", () => {
  it("finds the command under tail, head and grep filters", () => {
    expect(unpipedCommand("pnpm test test/a.test.ts 2>&1 | tail -15")).toBe(
      "pnpm test test/a.test.ts",
    );
    expect(unpipedCommand("pnpm test test/a.test.ts | head -40")).toBe("pnpm test test/a.test.ts");
    expect(
      unpipedCommand('pnpm test test/a.test.ts 2>&1 | grep -v "fatal: cannot change" | tail -15'),
    ).toBe("pnpm test test/a.test.ts");
  });

  it("leaves unfiltered commands, and filters over a pipeline or list, alone", () => {
    expect(unpipedCommand("pnpm test test/a.test.ts")).toBeNull();
    expect(unpipedCommand("pnpm test 2>&1")).toBeNull();
    expect(unpipedCommand("cat a | pnpm test | tail -5")).toBeNull();
    expect(unpipedCommand("pnpm check && pnpm test | tail -5")).toBeNull();
    expect(unpipedCommand("pnpm test | sort")).toBeNull();
  });
});

describe("summaryOutcome", () => {
  it("reads a vitest summary, and says nothing without one", () => {
    expect(summaryOutcome(PASS)).toBe("passed");
    expect(summaryOutcome(FAIL)).toBe("failed");
    expect(summaryOutcome(`\u001b[32m${PASS}\u001b[0m`)).toBe("passed");
    expect(summaryOutcome("Done in 2s\n")).toBeNull();
    expect(summaryOutcome(undefined)).toBeNull();
  });
});

describe("pipedEvidence", () => {
  const command = "pnpm test test/a.test.ts 2>&1 | tail -15";

  it("counts a piped run by its summary, not by the pipe's exit code", () => {
    expect(pipedEvidence(command, PASS, false)).toEqual({
      command: "pnpm test test/a.test.ts",
      outcome: "passed",
    });
    expect(pipedEvidence(command, FAIL, false)?.outcome).toBe("failed");
  });

  it("never counts a piped run whose summary was filtered away", () => {
    expect(pipedEvidence(command, "", false)).toBeNull();
    expect(pipedEvidence(command, "", true)?.outcome).toBe("failed");
    expect(pipedEvidence("pnpm test test/a.test.ts", PASS, false)).toBeNull();
  });
});
