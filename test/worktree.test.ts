import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { WorktreeError, ensureWorktree, removeWorktree } from "../src/run/worktree.js";

/**
 * A worktree is a claim about disk and a branch, so these tests use a real git
 * repo in a temp directory rather than a stub: the thing worth checking is what
 * git and the filesystem actually ended up with.
 */

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-worktree-"));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repo(): string {
  const dir = tempDir();
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("ensureWorktree", () => {
  it("checks the ticket out on its own branch, at the main checkout's commit", async () => {
    const root = repo();

    const tree = await ensureWorktree(root, "T-4f4f27ad");

    expect(tree).toEqual({
      path: join(root, ".zelio", "worktrees", "T-4f4f27ad"),
      branch: "zelio/T-4f4f27ad",
      created: true,
    });
    expect(readFileSync(join(tree.path, "README.md"), "utf8")).toBe("a repo\n");
    expect(git(tree.path, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("zelio/T-4f4f27ad");
    expect(git(tree.path, "rev-parse", "HEAD")).toBe(git(root, "rev-parse", "HEAD"));
  });

  it("starts from main, not from the branch currently checked out", async () => {
    const root = repo();
    const base = git(root, "rev-parse", "main").trim();
    git(root, "switch", "-q", "-c", "feature/unmerged");
    writeFileSync(join(root, "unmerged.txt"), "not part of the ticket\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "feat: unmerged work");

    const tree = await ensureWorktree(root, "T-4f4f27ad");

    expect(git(tree.path, "rev-parse", "HEAD").trim()).toBe(base);
    expect(existsSync(join(tree.path, "unmerged.txt"))).toBe(false);
  });

  it("hands back the same checkout instead of a second one", async () => {
    const root = repo();
    const first = await ensureWorktree(root, "T-4f4f27ad");
    writeFileSync(join(first.path, "notes.txt"), "work in progress\n");

    const again = await ensureWorktree(root, "T-4f4f27ad");

    expect(again.created).toBe(false);
    expect(again.path).toBe(first.path);
    // The point of keeping it: yesterday's work is still in the checkout.
    expect(readFileSync(join(again.path, "notes.txt"), "utf8")).toBe("work in progress\n");
  });

  it("re-attaches the branch when the checkout was removed but the branch kept", async () => {
    const root = repo();
    const first = await ensureWorktree(root, "T-4f4f27ad");
    git(root, "worktree", "remove", "--force", first.path);
    expect(existsSync(first.path)).toBe(false);

    const again = await ensureWorktree(root, "T-4f4f27ad");

    expect(again.created).toBe(true);
    expect(existsSync(join(again.path, "README.md"))).toBe(true);
    // Not `-b` again: one branch per ticket, or `git branch` would collect them.
    expect(git(root, "branch", "--list", "zelio/T-4f4f27ad")).toContain("zelio/T-4f4f27ad");
    expect(git(root, "branch", "--list", "zelio/*").trim().split("\n")).toHaveLength(1);
  });

  it("refuses a checkout path it did not create", async () => {
    const root = repo();
    mkdirSync(join(root, ".zelio", "worktrees", "T-deadbeef"), { recursive: true });

    await expect(ensureWorktree(root, "T-deadbeef")).rejects.toThrow(/is not a git worktree/);
  });

  it("says why a directory that is not a repo cannot run tickets", async () => {
    const root = tempDir();

    await expect(ensureWorktree(root, "T-4f4f27ad")).rejects.toThrow(/not a git repository/);
    // Nothing was written to a directory it could not use.
    expect(existsSync(join(root, ".zelio"))).toBe(false);
  });

  it("refuses a repo with no commits, since there is nothing to branch from", async () => {
    const root = tempDir();
    git(root, "init", "-q", "-b", "main");

    await expect(ensureWorktree(root, "T-4f4f27ad")).rejects.toThrow(/no commits/);
  });

  it("rejects an id that would escape the worktree directory", async () => {
    const root = repo();

    await expect(ensureWorktree(root, "../../etc")).rejects.toBeInstanceOf(WorktreeError);
    expect(existsSync(join(root, ".zelio"))).toBe(false);
  });
});

describe("removeWorktree", () => {
  it("drops the checkout and its registration but keeps the branch", async () => {
    const root = repo();
    const tree = await ensureWorktree(root, "T-4f4f27ad");

    expect(await removeWorktree(root, "T-4f4f27ad")).toBe(true);

    expect(existsSync(tree.path)).toBe(false);
    expect(git(root, "worktree", "list", "--porcelain")).not.toContain(tree.path);
    // The branch is the record of what landed, so it outlives the checkout.
    expect(git(root, "branch", "--list", "zelio/T-4f4f27ad")).toContain("zelio/T-4f4f27ad");
  });

  it("is a no-op when the ticket has no checkout", async () => {
    const root = repo();

    expect(await removeWorktree(root, "T-4f4f27ad")).toBe(false);
    expect(existsSync(join(root, ".zelio"))).toBe(false);
  });
});
