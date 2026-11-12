import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  WorktreeError,
  ensureWorktree,
  removeWorktree,
  retireWorktree,
} from "../src/run/worktree.js";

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

function repoWithOrigin(): { root: string; origin: string } {
  const root = repo();
  const origin = tempDir();
  git(origin, "init", "-q", "--bare");
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "-q", "-u", "origin", "main");
  return { root, origin };
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("ensureWorktree", () => {
  it("checks the ticket out on a branch named from its title, at main's commit", async () => {
    const root = repo();

    const tree = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");

    expect(tree).toEqual({
      path: join(root, ".zelio", "worktrees", "T-4f4f27ad"),
      branch: "feat/add-title-search-to-the-board_T-4f4f27ad",
      created: true,
    });
    expect(readFileSync(join(tree.path, "README.md"), "utf8")).toBe("a repo\n");
    expect(git(tree.path, "branch", "--show-current").trim()).toBe(
      "feat/add-title-search-to-the-board_T-4f4f27ad",
    );
    expect(git(tree.path, "rev-parse", "HEAD")).toBe(git(root, "rev-parse", "HEAD"));
  });

  it("gives two tickets with the same title different branches", async () => {
    const root = repo();
    const title = "Add title search to the board";

    const first = await ensureWorktree(root, "T-4f4f27ad", title);
    const second = await ensureWorktree(root, "T-9c9c9c9c", title);

    expect(first.branch).toBe("feat/add-title-search-to-the-board_T-4f4f27ad");
    expect(second.branch).toBe("feat/add-title-search-to-the-board_T-9c9c9c9c");
    expect(git(first.path, "branch", "--show-current").trim()).toBe(first.branch);
    expect(git(second.path, "branch", "--show-current").trim()).toBe(second.branch);
    // The id-derived ref is gone; both tickets have a reviewable title branch.
    expect(git(root, "branch", "--list", "zelio/*")).toBe("");
  });

  it("caps a long title's slug at a whole word before appending the id", async () => {
    const root = repo();
    const title =
      "Add an Agents page with stored model, harness, thinking level and extra prompt per profile";

    const first = await ensureWorktree(root, "T-1d62fb9c", title);
    const second = await ensureWorktree(root, "T-4f4f27ad", title);

    const slug = first.branch.slice("feat/".length).split("_")[0]!;
    expect(first.branch.startsWith("feat/")).toBe(true);
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith("-")).toBe(false);
    // A whole word, not a truncated one: the last piece survived intact.
    expect(first.branch).toBe("feat/add-an-agents-page-with-stored-model_T-1d62fb9c");
    expect(git(first.path, "branch", "--show-current").trim()).toBe(first.branch);
    // The id stays the collision suffix, so the shared title is still two branches.
    expect(second.branch).toBe("feat/add-an-agents-page-with-stored-model_T-4f4f27ad");
    expect(git(second.path, "branch", "--show-current").trim()).toBe(second.branch);
  });

  it("hard-cuts a single-word title at the slug limit instead of producing no branch", async () => {
    const root = repo();
    const word = "q".repeat(60);

    const tree = await ensureWorktree(root, "T-4f4f27ad", word);

    // No word boundary to cut at, so the slug is cut at the limit and kept.
    expect(tree.branch).toBe(`chore/${word.slice(0, 40)}_T-4f4f27ad`);
    expect(tree.branch.slice("chore/".length).split("_")[0]!).toHaveLength(40);
    expect(tree.branch.endsWith("-")).toBe(false);
    expect(git(tree.path, "branch", "--show-current").trim()).toBe(tree.branch);
  });

  it("reads an existing checkout's branch instead of naming a new one from the title", async () => {
    const root = repo();
    const first = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");

    const again = await ensureWorktree(root, "T-4f4f27ad", "Fix a different thing entirely");

    expect(again.created).toBe(false);
    expect(again.branch).toBe("feat/add-title-search-to-the-board_T-4f4f27ad");
    expect(git(again.path, "branch", "--show-current").trim()).toBe(again.branch);
    expect(again.branch).toBe(first.branch);
    expect(git(root, "branch", "--list", "fix/*")).toBe("");
  });

  it("records the branch an older id-derived checkout is actually on", async () => {
    const root = repo();
    const path = join(root, ".zelio", "worktrees", "T-4f4f27ad");
    mkdirSync(join(root, ".zelio", "worktrees"), { recursive: true });
    git(root, "worktree", "add", "-b", "zelio/T-4f4f27ad", path, "main");

    const tree = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");

    expect(tree.created).toBe(false);
    expect(tree.branch).toBe("zelio/T-4f4f27ad");
    expect(git(path, "branch", "--show-current").trim()).toBe("zelio/T-4f4f27ad");
    expect(git(root, "branch", "--list", "feat/*")).toBe("");
  });

  it("falls back to chore for an unknown verb and to the id for an empty slug", async () => {
    const root = repo();

    const unknown = await ensureWorktree(root, "T-11111111", "Token gate rollout");
    const empty = await ensureWorktree(root, "T-22222222", "→");

    expect(unknown.branch).toBe("chore/token-gate-rollout_T-11111111");
    expect(empty.branch).toBe("chore/T-22222222");
    expect(git(unknown.path, "branch", "--show-current").trim()).toBe(unknown.branch);
    expect(git(empty.path, "branch", "--show-current").trim()).toBe(empty.branch);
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
    const title = "Add title search to the board";
    const first = await ensureWorktree(root, "T-4f4f27ad", title);
    git(root, "worktree", "remove", "--force", first.path);
    expect(existsSync(first.path)).toBe(false);

    const again = await ensureWorktree(root, "T-4f4f27ad", title);

    expect(again.created).toBe(true);
    expect(again.branch).toBe("feat/add-title-search-to-the-board_T-4f4f27ad");
    expect(existsSync(join(again.path, "README.md"))).toBe(true);
    // Not `-b` again: one branch per ticket, or `git branch` would collect them.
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

describe("retireWorktree", () => {
  it("removes the checkout, the local branch and the branch on origin", async () => {
    const { root } = repoWithOrigin();
    const tree = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");
    git(tree.path, "push", "-q", "-u", "origin", "HEAD");
    expect(git(root, "ls-remote", "--heads", "origin", tree.branch)).toContain(tree.branch);

    expect(await retireWorktree(root, "T-4f4f27ad", tree.branch)).toBe(true);

    expect(existsSync(tree.path)).toBe(false);
    expect(git(root, "worktree", "list", "--porcelain")).not.toContain(tree.path);
    expect(git(root, "branch", "--list", tree.branch)).toBe("");
    await vi.waitFor(
      () => expect(git(root, "ls-remote", "--heads", "origin", tree.branch)).toBe(""),
      { timeout: 5_000 },
    );
  });

  it("removes the checkout and branch even without an origin", async () => {
    const root = repo();
    const tree = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");

    expect(await retireWorktree(root, "T-4f4f27ad", tree.branch)).toBe(true);

    expect(existsSync(tree.path)).toBe(false);
    expect(git(root, "branch", "--list", tree.branch)).toBe("");
  });

  it("removes the local checkout and branch when origin is unreachable", async () => {
    const root = repo();
    git(root, "remote", "add", "origin", join(tempDir(), "missing.git"));
    const tree = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");

    expect(await retireWorktree(root, "T-4f4f27ad", tree.branch)).toBe(true);

    expect(existsSync(tree.path)).toBe(false);
    expect(git(root, "branch", "--list", tree.branch)).toBe("");
  });

  it("reads the branch from the checkout when the ticket never recorded one", async () => {
    const root = repo();
    // A ticket from before the branch column was on the id-derived branch.
    const tree = await ensureWorktree(root, "T-4f4f27ad");

    expect(await retireWorktree(root, "T-4f4f27ad")).toBe(true);

    expect(git(root, "branch", "--list", tree.branch)).toBe("");
  });

  it("does not delete a branch the checkout drifted to", async () => {
    const { root } = repoWithOrigin();
    const tree = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");
    git(tree.path, "checkout", "-b", "feat/other-work");
    git(tree.path, "push", "-q", "-u", "origin", "feat/other-work");

    expect(await retireWorktree(root, "T-4f4f27ad", tree.branch)).toBe(true);

    expect(git(root, "branch", "--list", "feat/other-work")).toContain("feat/other-work");
    expect(git(root, "ls-remote", "--heads", "origin", "feat/other-work")).toContain(
      "feat/other-work",
    );
    expect(git(root, "branch", "--list", tree.branch)).toBe("");
  });

  it("does not use a drifted checkout as the ticket branch when none is recorded", async () => {
    const { root } = repoWithOrigin();
    const tree = await ensureWorktree(root, "T-4f4f27ad");
    git(tree.path, "checkout", "-b", "feat/other-work");
    git(tree.path, "push", "-q", "-u", "origin", "feat/other-work");

    expect(await retireWorktree(root, "T-4f4f27ad")).toBe(true);

    expect(git(root, "branch", "--list", "feat/other-work")).toContain("feat/other-work");
    expect(git(root, "ls-remote", "--heads", "origin", "feat/other-work")).toContain(
      "feat/other-work",
    );
  });

  it("never deletes the default branch, even when it is recorded", async () => {
    const { root } = repoWithOrigin();
    const tree = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");

    expect(await retireWorktree(root, "T-4f4f27ad", "main")).toBe(true);

    expect(git(root, "branch", "--list", "main")).toContain("main");
    expect(git(root, "ls-remote", "--heads", "origin", "main")).toContain("main");
    expect(git(root, "branch", "--list", tree.branch)).toContain(tree.branch);
  });

  it("does not wait for a slow origin before retiring locally", async () => {
    const { root, origin } = repoWithOrigin();
    const tree = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");
    git(tree.path, "push", "-q", "-u", "origin", "HEAD");
    mkdirSync(join(origin, "hooks"), { recursive: true });
    const hook = join(origin, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nsleep 3\n");
    chmodSync(hook, 0o755);

    expect(await retireWorktree(root, "T-4f4f27ad", tree.branch)).toBe(true);

    // The checkout and local branch are done; the remote push is still sleeping.
    expect(existsSync(tree.path)).toBe(false);
    expect(git(root, "branch", "--list", tree.branch)).toBe("");
    expect(git(root, "ls-remote", "--heads", "origin", tree.branch)).toContain(tree.branch);
    await vi.waitFor(
      () => expect(git(root, "ls-remote", "--heads", "origin", tree.branch)).toBe(""),
      { timeout: 8_000 },
    );
  }, 12_000);
});

describe("removeWorktree", () => {
  it("drops the checkout and its registration but keeps the branch", async () => {
    const root = repo();
    const tree = await ensureWorktree(root, "T-4f4f27ad", "Add title search to the board");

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
