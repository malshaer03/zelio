import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { missingProgram, programOf, unrunnableCheck } from "../src/run/verify-commands.js";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function checkout(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-verify-cmd-"));
  made.push(dir);
  return dir;
}

describe("programOf", () => {
  it("reads the program after any NAME=value prefixes and quotes", () => {
    expect(programOf("pnpm test test/a.test.ts")).toBe("pnpm");
    expect(programOf("CI=1 FOO=bar pnpm test")).toBe("pnpm");
    expect(programOf('"./scripts/check.sh" --fast')).toBe("./scripts/check.sh");
    expect(programOf("   ")).toBeNull();
  });
});

describe("missingProgram", () => {
  it("finds programs on PATH and shell builtins", () => {
    const cwd = checkout();
    expect(missingProgram("git status", cwd)).toBeNull();
    expect(missingProgram("test -f state.txt", cwd)).toBeNull();
    expect(missingProgram("cd sub && git status", cwd)).toBeNull();
  });

  it("names a misspelled program", () => {
    // The card that started this: `pnpm` typed as `ppnm`.
    expect(missingProgram("ppnm-zelio-missing test test/a.test.ts", checkout())).toBe(
      "ppnm-zelio-missing",
    );
  });

  it("checks a path-like program as a file in the checkout", () => {
    const cwd = checkout();
    mkdirSync(join(cwd, "scripts"));
    writeFileSync(join(cwd, "scripts", "check.sh"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(cwd, "scripts", "check.sh"), 0o755);
    expect(missingProgram("./scripts/check.sh --fast", cwd)).toBeNull();
    expect(missingProgram("./scripts/missing.sh", cwd)).toBe("./scripts/missing.sh");
  });
});

describe("unrunnableCheck", () => {
  it("explains the first check that cannot run and passes runnable ones", () => {
    const cwd = checkout();
    expect(unrunnableCheck([{ label: "status", command: "git status" }], cwd)).toBeNull();
    expect(
      unrunnableCheck(
        [
          { label: "status", command: "git status" },
          { label: "unit", command: "ppnm-zelio-missing test test/a.test.ts" },
        ],
        cwd,
      ),
    ).toBe(
      'Verify command "ppnm-zelio-missing test test/a.test.ts" cannot run: "ppnm-zelio-missing" is not a command on this machine. Fix its spelling or pick a command the repository has.',
    );
  });
});
