import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { scoutRepo } from "../src/orchestrator/explore.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/scout-harness.mjs", import.meta.url));

describe("the repo scout", () => {
  it("returns the cited answer after one prompt", async () => {
    await expect(
      scoutRepo({
        question: "where is ticket status written?",
        paths: ["src/db"],
        command: FIXTURE,
      }),
    ).resolves.toContain("src/db/db.ts:12");
  });

  it("refuses a question it was not given", async () => {
    await expect(scoutRepo({ question: "   ", command: FIXTURE })).rejects.toThrow(/question/);
  });

  it("reports a harness that writes no answer instead of returning silence", async () => {
    await expect(
      scoutRepo({ question: "anything", command: "false", timeoutMs: 20_000 }),
    ).rejects.toThrow(/exited|no answer/);
  });
});
