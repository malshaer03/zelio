import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The version in the package.json that ships one level above `dir` (dist/ or src/). */
export function readPackageVersion(dir: string): string {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, "..", "package.json"), "utf8")) as {
      version?: string;
    };
    return manifest.version ?? "unknown";
  } catch {
    return "unknown";
  }
}
