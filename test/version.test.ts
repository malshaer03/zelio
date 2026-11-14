import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import pkg from "../package.json" with { type: "json" };
import { readPackageVersion } from "../src/version.js";

describe("readPackageVersion", () => {
  it("reads the version from the package.json next to the source directory", () => {
    const srcDir = fileURLToPath(new URL("../src", import.meta.url));
    expect(readPackageVersion(srcDir)).toBe(pkg.version);
  });

  it("says unknown when there is no package.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "zelio-version-"));
    try {
      expect(readPackageVersion(join(dir, "dist"))).toBe("unknown");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
