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
  // The approved test from T-db46f00f's kind of ticket: a fixture with a type
  // the checker could not infer, and a check that raced React's render.
  const APPROVED = [
    'import { it, expect } from "vitest";',
    "const plan = { questions: [] };",
    'it("opens one menu", async () => {',
    "  open();",
    '  expect(row("codex-big")).not.toBeNull();',
    '  expect(sent.model).toBe("codex-big");',
    "});",
    "",
  ].join("\n");

  function approved() {
    const { root, git } = repo();
    writeFileSync(join(root, "test", "a.test.ts"), APPROVED);
    writeFileSync(join(root, "test", "b.sh"), "grep -qx ready state.txt\n");
    git("add", "-A");
    git("commit", "-qm", "approved tests");
    return { root, sha: git("rev-parse", "HEAD") };
  }

  it("lets the developer fix a type, add a wait and add tests around the approved checks", async () => {
    const { root, sha } = approved();
    writeFileSync(
      join(root, "test", "a.test.ts"),
      APPROVED.replace(
        "const plan = { questions: [] };",
        "const plan: { questions: Question[] } = { questions: [] };",
      )
        .replace("  open();", '  open();\n  await vi.waitFor(() => screen.getByText("codex-big"));')
        .concat('it("resets effort", () => {\n  expect(reset()).toBe("default");\n});\n'),
    );

    expect(await weakenedTests(root, sha, ["test/a.test.ts", "test/b.sh"])).toEqual([]);
  });

  it("reports a removed or loosened check, a skipped test and a deleted file", async () => {
    const { root, sha } = approved();
    writeFileSync(
      join(root, "test", "a.test.ts"),
      APPROVED.replace('it("opens one menu"', 'it.skip("opens one menu"').replace(
        '  expect(sent.model).toBe("codex-big");',
        "  expect(sent.model).toBeDefined();",
      ),
    );
    unlinkSync(join(root, "test", "b.sh"));

    const weakened = await weakenedTests(root, sha, ["test/a.test.ts", "test/b.sh"]);
    expect(weakened).toEqual([
      {
        file: "test/a.test.ts",
        lines: [
          'it("opens one menu", async () => {',
          'expect(sent.model).toBe("codex-big");',
          'it.skip("opens one menu", async () => {',
        ],
      },
      // A file with no recognisable check is held line by line.
      { file: "test/b.sh", lines: ["grep -qx ready state.txt"] },
    ]);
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
