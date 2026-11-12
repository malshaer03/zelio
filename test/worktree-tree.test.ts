import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { worktreeTree } from "../src/run/diff.js";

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

function repo(): { root: string; git: (...args: string[]) => string } {
  const root = mkdtempSync(join(tmpdir(), "zelio-tree-"));
  made.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "one\n");
  writeFileSync(join(root, ".gitignore"), "ignored.log\n");
  git("add", "a.txt", ".gitignore");
  git("commit", "-qm", "init");
  return { root, git };
}

describe("worktreeTree", () => {
  it("is the same for the same files and changes with a tracked or untracked edit", () => {
    const { root } = repo();
    const start = worktreeTree(root);
    expect(start).toMatch(/^[0-9a-f]{40,64}$/);
    expect(worktreeTree(root)).toBe(start);

    writeFileSync(join(root, "a.txt"), "two\n");
    const edited = worktreeTree(root);
    expect(edited).not.toBe(start);

    writeFileSync(join(root, "new.txt"), "fresh\n");
    expect(worktreeTree(root)).not.toBe(edited);
  });

  it("ignores ignored files and a commit that changes no content", () => {
    const { root, git } = repo();
    writeFileSync(join(root, "a.txt"), "two\n");
    const before = worktreeTree(root);

    writeFileSync(join(root, "ignored.log"), "noise\n");
    expect(worktreeTree(root)).toBe(before);

    git("commit", "-qam", "commit the edit");
    expect(worktreeTree(root)).toBe(before);
  });

  it("never touches the real index", () => {
    const { root, git } = repo();
    writeFileSync(join(root, "a.txt"), "two\n");
    writeFileSync(join(root, "new.txt"), "fresh\n");
    const status = git("status", "--porcelain");

    worktreeTree(root);

    // Still unstaged and untracked: the hash was built in a throwaway index.
    expect(git("status", "--porcelain")).toBe(status);
    expect(status).toContain(" M a.txt");
    expect(status).toContain("?? new.txt");
  });

  it("is null outside a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "zelio-tree-plain-"));
    made.push(dir);
    expect(worktreeTree(dir)).toBeNull();
  });
});
