import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { ensureWorktree, worktreePath } from "../src/run/worktree.js";

/**
 * A merge happens on GitHub, not here. These tests stand a fake `gh` in front
 * of a real temp repo and real worktree, because the thing worth checking is
 * the pair of side effects: the card moves and the checkout goes away.
 */

const PORT = 7470;
const HOST = `127.0.0.1:${PORT}`;
const GH_INTERVAL_MS = 20;

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];

function tempDir(prefix = "zelio-merge-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repo(): string {
  const dir = tempDir("zelio-merge-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for the GitHub CLI: fixed output, and a log of how it was asked. */
function fakeGh(script: string): { command: string; calls: () => string[] } {
  const dir = tempDir("zelio-merge-gh-");
  const log = join(dir, "calls");
  const command = join(dir, "gh");
  writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\n${script}\n`);
  chmodSync(command, 0o755);
  return {
    command,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []),
  };
}

function merged(url = "https://github.com/example/repo/pull/12"): string {
  return `printf '%s\\n' '${JSON.stringify({ state: "MERGED", url })}'`;
}

function open(): string {
  return `printf '%s\\n' '${JSON.stringify({ state: "OPEN", url: "https://github.com/example/repo/pull/12" })}'`;
}

/** Closed without a merge: the work is not landing, whatever the diff said. */
function closed(delaySeconds = 0): string {
  const wait = delaySeconds > 0 ? `sleep ${delaySeconds}\n` : "";
  return `${wait}printf '%s\\n' '${JSON.stringify({ state: "CLOSED", url: "https://github.com/example/repo/pull/12" })}'`;
}

/**
 * The state GitHub has been seen reporting for one poll around a merge: CLOSED
 * first, MERGED once it settles. The card must survive the first answer.
 */
function closedThenMerged(): string {
  return `n=$(cat .gh-n 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > .gh-n
if [ "$n" -le 1 ]; then
  printf '%s\\n' '${JSON.stringify({ state: "CLOSED", url: "https://github.com/example/repo/pull/12" })}'
else
  printf '%s\\n' '${JSON.stringify({ state: "MERGED", url: "https://github.com/example/repo/pull/12" })}'
fi`;
}

/** A merge timestamp outranks a state that still says CLOSED. */
function closedWithMergedAt(): string {
  return `printf '%s\\n' '${JSON.stringify({ state: "CLOSED", mergedAt: "2026-11-06T16:13:05Z", url: "https://github.com/example/repo/pull/12" })}'`;
}

/** A ticket that has been worked on and is waiting for its pull request. */
async function inReview(db: ZelioDb, root: string): Promise<Ticket> {
  const ticket = db.createTicket({
    title: "Add email digests",
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    likely_files: ["src/digest/"],
  });
  db.confirmTicket(ticket.id);
  db.transition(ticket.id, "queued", { profile: "developer" });
  await ensureWorktree(root, ticket.id);
  db.transition(ticket.id, "in_progress");
  return db.transition(ticket.id, "review");
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`${label} never happened`);
    },
    { timeout: 15_000, interval: 10 },
  );
}

function board(root: string, ghCommand: string) {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    ghCommand,
    mergePollMs: GH_INTERVAL_MS,
  });
  return { db, app, token };
}

describe("watching a merge", () => {
  it("moves the ticket to done and removes its worktree when the PR is merged", async () => {
    const root = repo();
    const gh = fakeGh(merged());
    const { db } = board(root, gh.command);
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);

    await waitFor(
      () => db.getTicket(ticket.id)?.state === "done" && !existsSync(path),
      "the merge to be noticed",
    );

    // The checkout is gone from the disk and from git's own registry.
    expect(existsSync(path)).toBe(false);
    expect(git(root, "worktree", "list", "--porcelain")).not.toContain(path);
    // The branch stays: the merge is what happened, and `zelio/T-<id>` records it.
    expect(git(root, "branch", "--list", `zelio/${ticket.id}`)).toContain(`zelio/${ticket.id}`);

    const comment = db
      .listComments(ticket.id)
      .find((entry) => entry.author === "github" && entry.type === "system");
    expect(comment?.text).toContain("https://github.com/example/repo/pull/12");
    // The watcher asks about the state; it never treats `gh` as a merge tool.
    expect(gh.calls()[0]).toContain("pr view");
    expect(gh.calls()[0]).toContain("state");
  });

  it("does not delete a card when the merge reports closed for one poll", async () => {
    // The regression: a transient CLOSED at merge time deleted the ticket
    // instead of moving it to done.
    const root = repo();
    const gh = fakeGh(closedThenMerged());
    const { db } = board(root, gh.command);
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);

    await waitFor(
      () => db.getTicket(ticket.id)?.state === "done" && !existsSync(path),
      "the merge to settle after the transient close",
    );

    expect(db.getTicket(ticket.id)?.state).toBe("done");
    expect(existsSync(path)).toBe(false);
    expect(git(root, "branch", "--list", `zelio/${ticket.id}`)).toContain(`zelio/${ticket.id}`);
  });

  it("treats a close that carries a merge timestamp as merged", async () => {
    const root = repo();
    const gh = fakeGh(closedWithMergedAt());
    const { db } = board(root, gh.command);
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);

    await waitFor(
      () => db.getTicket(ticket.id)?.state === "done" && !existsSync(path),
      "the merge timestamp to win",
    );
    expect(existsSync(path)).toBe(false);
  });

  it("leaves the ticket and its worktree alone while the PR is still open", async () => {
    const root = repo();
    const gh = fakeGh(open());
    const { db } = board(root, gh.command);
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);

    // Two passes: one observation is not enough to call the merge settled.
    await waitFor(() => gh.calls().length >= 2, "a second poll");

    expect(db.getTicket(ticket.id)?.state).toBe("review");
    expect(existsSync(join(path, ".git"))).toBe(true);
    expect(db.listComments(ticket.id).some((entry) => entry.author === "github")).toBe(false);
  });

  it("stays quiet when gh exits non-zero", async () => {
    const root = repo();
    const gh = fakeGh('echo "gh: not logged in" >&2\nexit 1');
    const { db, app } = board(root, gh.command);
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);

    await waitFor(() => gh.calls().length >= 2, "a second poll");

    expect(db.getTicket(ticket.id)?.state).toBe("review");
    expect(existsSync(join(path, ".git"))).toBe(true);
    expect(db.listComments(ticket.id)).toHaveLength(0);
    // "No error reaches the person": the board is still answering.
    const health = await app.request(`http://${HOST}/api/health`);
    expect(health.status).toBe(200);
  });

  it("stays quiet when gh is not installed", async () => {
    const root = repo();
    const { db, app } = board(root, join(tempDir("zelio-merge-missing-"), "gh"));
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);

    await new Promise((resolve) => setTimeout(resolve, GH_INTERVAL_MS * 3));

    expect(db.getTicket(ticket.id)?.state).toBe("review");
    expect(existsSync(join(path, ".git"))).toBe(true);
    expect((await app.request(`http://${HOST}/api/health`)).status).toBe(200);
  });
});

describe("a pull request closed without a merge", () => {
  it("waits for a second observation before deleting the card", async () => {
    // Deleting is destructive; one answer from a settling GitHub is not proof.
    const root = repo();
    const gh = fakeGh(closed(0.2));
    const { db } = board(root, gh.command);
    const ticket = await inReview(db, root);

    await waitFor(() => gh.calls().length >= 1, "the first close observation");
    expect(db.getTicket(ticket.id)?.state).toBe("review");

    await waitFor(() => db.getTicket(ticket.id) === null, "the second observation to delete");
  });

  it("deletes the ticket, its history and its worktree, and keeps the branch", async () => {
    const root = repo();
    const gh = fakeGh(closed());
    const { db } = board(root, gh.command);
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);
    db.addComment({ ticket_id: ticket.id, type: "done", text: "Pushed and opened a PR" });

    const deleted: string[] = [];
    db.onChange((event) => {
      if (event.type === "ticket_deleted") deleted.push(event.ticket.id);
    });

    await waitFor(() => db.getTicket(ticket.id) === null, "the card to be deleted");

    // The card is gone from the board, and so is everything hanging off it: a
    // comment on a ticket nobody can open is debris, not a record.
    expect(db.listTickets()).toHaveLength(0);
    expect(db.listComments(ticket.id)).toHaveLength(0);

    // The board is told, or it would keep drawing a card that no longer exists.
    expect(deleted).toEqual([ticket.id]);

    // The checkout follows the card; the branch outlives both, because with the
    // row gone it is the only account of what the ticket did.
    await waitFor(() => !existsSync(path), "the worktree to go away");
    expect(git(root, "worktree", "list", "--porcelain")).not.toContain(path);
    expect(git(root, "branch", "--list", `zelio/${ticket.id}`)).toContain(`zelio/${ticket.id}`);
  });

  it("leaves a card that was sent back while gh was answering", async () => {
    const root = repo();
    // Slow enough that the card can move out of review mid-observation.
    const gh = fakeGh(closed(0.6));
    const { db } = board(root, gh.command);
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);

    await waitFor(() => gh.calls().length >= 1, "gh to be asked");
    db.transition(ticket.id, "in_progress");

    // Past the point where the answer arrives.
    await new Promise((resolve) => setTimeout(resolve, 800));

    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(existsSync(join(path, ".git"))).toBe(true);
  });
});
