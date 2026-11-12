import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { isTestPath, redCheck } from "../src/run/red-check.js";

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A repo on `main` with one commit holding `src.txt`; the worktree is the repo itself. */
function repo(content: string): string {
  const root = mkdtempSync(join(tmpdir(), "zelio-red-test-"));
  made.push(root);
  const inRoot = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  inRoot("init", "-q", "-b", "main");
  writeFileSync(join(root, "src.txt"), content);
  inRoot("add", "src.txt");
  inRoot("commit", "-qm", "init");
  return root;
}

describe("isTestPath", () => {
  it("recognises test files by location or name", () => {
    for (const path of [
      "test/a.test.ts",
      "src/x.spec.tsx",
      "pkg/__tests__/y.js",
      "tests/test_z.py",
      "foo_test.go",
    ]) {
      expect(isTestPath(path), path).toBe(true);
    }
    for (const path of ["src/app.ts", "README.md", "src/testing.ts"]) {
      expect(isTestPath(path), path).toBe(false);
    }
  });
});

describe("redCheck", () => {
  it("proves nothing when every check still passes on the old code", async () => {
    const root = repo("hello\n");
    // The developer adds a test file and changes the source; the check only looks for "hello".
    writeFileSync(join(root, "src.txt"), "hello world\n");
    mkdirSync(join(root, "test"));
    writeFileSync(join(root, "test/check.sh"), "grep -q hello src.txt\n");

    const result = await redCheck(root, [{ label: "Has hello", command: "grep -q hello src.txt" }]);

    expect(result).toEqual({ kind: "proves-nothing", testFiles: ["test/check.sh"] });
  });

  it("distinguishes when a check fails on the old code", async () => {
    const root = repo("old\n");
    writeFileSync(join(root, "src.txt"), "ready\n");

    const result = await redCheck(root, [{ label: "Is ready", command: "grep -qx ready src.txt" }]);

    expect(result).toEqual({ kind: "distinguishes" });
  });

  it("removes its temporary worktree", async () => {
    const root = repo("old\n");
    writeFileSync(join(root, "src.txt"), "ready\n");

    await redCheck(root, [{ label: "Is ready", command: "grep -qx ready src.txt" }]);

    const worktrees = execFileSync("git", ["-C", root, "worktree", "list", "--porcelain"], {
      env: gitEnv,
      encoding: "utf8",
    })
      .split("\n")
      .filter((line) => line.startsWith("worktree "));
    expect(worktrees).toHaveLength(1);
  });

  it("leaves the ticket's own node_modules in place after linking it into the old code", async () => {
    // The temporary tree borrows node_modules through a symlink so checks can
    // run without an install. Cleanup must remove the link, never its target.
    const root = repo("old\n");
    writeFileSync(join(root, ".gitignore"), "node_modules\n");
    mkdirSync(join(root, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(root, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
    writeFileSync(join(root, "src.txt"), "ready\n");

    const result = await redCheck(root, [
      { label: "Dependency visible", command: "test -f node_modules/dep/index.js" },
      { label: "Is ready", command: "grep -qx ready src.txt" },
    ]);

    // The dependency was reachable from the old code, and the source check
    // failed there, so the checks distinguish the change.
    expect(result).toEqual({ kind: "distinguishes" });
    expect(existsSync(join(root, "node_modules", "dep", "index.js"))).toBe(true);
  });

  it("runs the old code with pnpm's dependency check off and CI cleared", async () => {
    // pnpm would otherwise try to reinstall into the linked node_modules and
    // remove it first. The check passes on the old code only if the guard is set.
    const root = repo("old\n");
    writeFileSync(join(root, "src.txt"), "ready\n");

    const result = await redCheck(
      root,
      [
        {
          label: "Guarded",
          command: 'test "$pnpm_config_verify_deps_before_run" = false && test -z "$CI"',
        },
      ],
      { env: { ...process.env, CI: "true" } },
    );

    expect(result).toEqual({ kind: "proves-nothing", testFiles: [] });
  });

  it("is unavailable outside a git repository and never throws", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zelio-red-test-plain-"));
    made.push(dir);

    const result = await redCheck(dir, [{ label: "Anything", command: "true" }]);

    expect(result.kind).toBe("unavailable");
  });
});
