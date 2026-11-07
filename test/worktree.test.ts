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
  it("names the branch after the ticket's title in conventional form", async () => {
    const root = repo();

    const tree = await ensureWorktree(root, "T-4f4f27ad", {
      title: "Add a Quick button to the board",
    });

    expect(tree).toEqual({
      path: join(root, ".zelio", "worktrees", "T-4f4f27ad"),
      branch: "feat/add-a-quick-button-to-the-board",
      created: true,
    });
    expect(tree.branch).not.toContain("T-4f4f27ad");
    expect(readFileSync(join(tree.path, "README.md"), "utf8")).toBe("a repo\n");
    expect(git(tree.path, "branch", "--show-current").trim()).toBe(tree.branch);
    expect(git(tree.path, "rev-parse", "HEAD")).toBe(git(root, "rev-parse", "HEAD"));
  });

  it("falls back to the ticket id when the title has no usable characters", async () => {
    const root = repo();

    const tree = await ensureWorktree(root, "T-4f4f27ad", { title: "🎉 ???" });

    expect(tree.branch).toBe("feat/t-4f4f27ad");
    expect(git(tree.path, "branch", "--show-current").trim()).toBe(tree.branch);
  });

  it("keeps its branch when the title changes between two starts", async () => {
    const root = repo();
    const first = await ensureWorktree(root, "T-4f4f27ad", {
      title: "Add a Quick button to the board",
    });

    const again = await ensureWorktree(root, "T-4f4f27ad", {
      title: "Add a command palette instead",
    });

    expect(again.created).toBe(false);
    expect(again.branch).toBe(first.branch);
    expect(git(again.path, "branch", "--show-current").trim()).toBe(first.branch);
    expect(git(root, "branch", "--list", "feat/*").trim().split("\n")).toHaveLength(1);
  });

  it("keeps the ticket's branch after its checkout is removed and its title edited", async () => {
    const root = repo();
    const first = await ensureWorktree(root, "T-4f4f27ad", {
      title: "Add a Quick button to the board",
    });
    git(root, "worktree", "remove", "--force", first.path);

    const again = await ensureWorktree(root, "T-4f4f27ad", {
      title: "Add a command palette instead",
    });

    expect(again.created).toBe(true);
    expect(again.branch).toBe(first.branch);
    expect(git(root, "branch", "--list", "feat/*").trim().split("\n")).toHaveLength(1);
  });

  it("gives two tickets with the same title a branch each", async () => {
    const root = repo();
    const title = "Add a Quick button to the board";

    const first = await ensureWorktree(root, "T-4f4f27ad", { title });
    const second = await ensureWorktree(root, "T-1a2b3c4d", { title });

    expect(first.branch).toBe("feat/add-a-quick-button-to-the-board");
    expect(second.branch).toBe("feat/add-a-quick-button-to-the-board-2");
    expect(git(second.path, "branch", "--show-current").trim()).toBe(second.branch);
  });

  it("keeps a checkout that an older board put on zelio/T-<id>", async () => {
    const root = repo();
    const path = join(root, ".zelio", "worktrees", "T-4f4f27ad");
    git(root, "worktree", "add", path, "-b", "zelio/T-4f4f27ad", "main");

    const tree = await ensureWorktree(root, "T-4f4f27ad", { title: "Add a Quick button" });

    expect(tree).toEqual({ path, branch: "zelio/T-4f4f27ad", created: false });
  });

  it("re-attaches a legacy branch whose checkout was removed", async () => {
    const root = repo();
    git(root, "branch", "zelio/T-4f4f27ad", "main");

    const tree = await ensureWorktree(root, "T-4f4f27ad", { title: "Add a Quick button" });

    expect(tree.branch).toBe("zelio/T-4f4f27ad");
    expect(git(tree.path, "branch", "--show-current").trim()).toBe("zelio/T-4f4f27ad");
  });

  it("starts from main, not from the branch currently checked out", async () => {
    const root = repo();
    const base = git(root, "rev-parse", "main").trim();
    git(root, "switch", "-q", "-c", "feature/unmerged");
    writeFileSync(join(root, "unmerged.txt"), "not part of the ticket\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "feat: unmerged work");

    const tree = await ensureWorktree(root, "T-4f4f27ad", { title: "Add a Quick button" });

    expect(git(tree.path, "rev-parse", "HEAD").trim()).toBe(base);
    expect(existsSync(join(tree.path, "unmerged.txt"))).toBe(false);
  });

  it("hands back the same checkout instead of a second one", async () => {
    const root = repo();
    const first = await ensureWorktree(root, "T-4f4f27ad", { title: "Add a Quick button" });
    writeFileSync(join(first.path, "notes.txt"), "work in progress\n");

    const again = await ensureWorktree(root, "T-4f4f27ad", { title: "Add a Quick button" });

    expect(again.created).toBe(false);
    expect(again.path).toBe(first.path);
    // The point of keeping it: yesterday's work is still in the checkout.
    expect(readFileSync(join(again.path, "notes.txt"), "utf8")).toBe("work in progress\n");
  });

  it("re-attaches the branch when the checkout was removed but the branch kept", async () => {
    const root = repo();
    const first = await ensureWorktree(root, "T-4f4f27ad", { title: "Add a Quick button" });
    git(root, "worktree", "remove", "--force", first.path);
    expect(existsSync(first.path)).toBe(false);

    const again = await ensureWorktree(root, "T-4f4f27ad", { title: "Add a Quick button" });

    expect(again.created).toBe(true);
    expect(existsSync(join(again.path, "README.md"))).toBe(true);
    // Not `-b` again: one branch per ticket, or `git branch` would collect them.
    expect(again.branch).toBe(first.branch);
    expect(git(root, "branch", "--list", "feat/*").trim().split("\n")).toHaveLength(1);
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
    const tree = await ensureWorktree(root, "T-4f4f27ad", { title: "Add a Quick button" });

    expect(await removeWorktree(root, "T-4f4f27ad")).toBe(true);

    expect(existsSync(tree.path)).toBe(false);
    expect(git(root, "worktree", "list", "--porcelain")).not.toContain(tree.path);
    // The branch is the record of what landed, so it outlives the checkout.
    expect(git(root, "branch", "--list", tree.branch)).toContain(tree.branch);
  });

  it("is a no-op when the ticket has no checkout", async () => {
    const root = repo();

    expect(await removeWorktree(root, "T-4f4f27ad")).toBe(false);
    expect(existsSync(join(root, ".zelio"))).toBe(false);
  });
});
