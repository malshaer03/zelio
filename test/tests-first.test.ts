import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { Comment } from "../src/db/db.js";
import {
  TESTS_APPROVED_PREFIX,
  approvalComment,
  approvedTests,
  testsDiff,
  weakenedTests,
} from "../src/run/tests-first.js";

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

function repo() {
  const root = mkdtempSync(join(tmpdir(), "zelio-tests-first-"));
  made.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "test", "old.test.ts"), "it('a', () => {});\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  return { root, git };
}

const comment = (text: string, author = "zelio"): Comment =>
  ({ id: "c", ticket_id: "T-1", type: "system", author, text }) as Comment;

describe("approvedTests", () => {
  it("reads the commit and files back from the board's approval comment", () => {
    const sha = "a".repeat(40);
    const text = approvalComment(sha, ["test/a.test.ts", "test/b.test.ts"]);
    expect(text.startsWith(TESTS_APPROVED_PREFIX)).toBe(true);
    expect(approvedTests([comment("unrelated"), comment(text)])).toEqual({
      sha,
      files: ["test/a.test.ts", "test/b.test.ts"],
    });
  });

  it("ignores a person who writes the same words and is null before approval", () => {
    expect(approvedTests([])).toBeNull();
    expect(approvedTests([comment(approvalComment("b".repeat(40), ["x.test.ts"]), "user")])).toBe(
      null,
    );
  });
});

describe("weakenedTests", () => {
  it("allows added lines and reports changed, cut or deleted approved tests", async () => {
    const { root, git } = repo();
    writeFileSync(join(root, "test", "a.test.ts"), "expect(one).toBe(1);\nexpect(two).toBe(2);\n");
    writeFileSync(join(root, "test", "b.test.ts"), "expect(three).toBe(3);\n");
    git("add", "-A");
    git("commit", "-qm", "approved tests");
    const sha = git("rev-parse", "HEAD");
    const files = ["test/a.test.ts", "test/b.test.ts"];

    writeFileSync(
      join(root, "test", "a.test.ts"),
      "expect(one).toBe(1);\nexpect(two).toBe(2);\nexpect(four).toBe(4);\n",
    );
    expect(await weakenedTests(root, sha, files)).toEqual([]);

    writeFileSync(join(root, "test", "a.test.ts"), "expect(one).toBe(1);\n");
    unlinkSync(join(root, "test", "b.test.ts"));
    expect((await weakenedTests(root, sha, files)).toSorted()).toEqual(files);
  });
});

describe("testsDiff", () => {
  it("shows a changed test as a diff and a new test file in full", async () => {
    const { root, git } = repo();
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(root, "test", "old.test.ts"), "it('a', () => {});\nit('b', () => {});\n");
    writeFileSync(join(root, "test", "new.test.ts"), "it('opens one menu', () => {});\n");

    const diff = await testsDiff(root, base, ["test/old.test.ts", "test/new.test.ts"]);

    expect(diff).toContain("+it('b', () => {});");
    expect(diff).toContain("New file test/new.test.ts:\nit('opens one menu', () => {});");
  });
});
