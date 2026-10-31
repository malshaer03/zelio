import { describe, expect, it } from "vitest";

import { toolLabel } from "../src/orchestrator/runtime.js";

/**
 * The status line is only honest if its words come from the tool event. These
 * tests pin the mapping, including the two rules that matter: never name a
 * phase, and never shorten a long path into something unrecognisable.
 */
describe("toolLabel", () => {
  it("names the file it is reading", () => {
    expect(toolLabel("read", { path: "src/server/app.ts" })).toBe("Reading src/server/app.ts");
  });

  it("says what it is searching for", () => {
    expect(toolLabel("grep", { pattern: "confirm" })).toBe("Searching the repo for “confirm”");
  });

  it("names the site it is fetching, not the whole URL", () => {
    expect(toolLabel("web_fetch", { url: "https://github.com/malshaer03/zelio" })).toBe(
      "Fetching github.com",
    );
  });

  it("keeps an unknown tool's own name instead of inventing one", () => {
    expect(toolLabel("spawn_agent", {})).toBe("spawn_agent");
  });

  it("clips a long path to one line", () => {
    const long = `src/${"deep/".repeat(20)}file.ts`;
    const label = toolLabel("read", { path: long });
    expect(label.length).toBeLessThanOrEqual("Reading ".length + 46);
    expect(label.endsWith("…")).toBe(true);
  });
});
