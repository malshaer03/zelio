import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { MergeWatcher } from "../src/run/merge-watch.js";
import type { AgentEvent, AgentRun, AgentRuntime } from "../src/run/types.js";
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

/** A repo with a real origin, because a resolution has to be able to push. */
function repoWithOrigin(): string {
  const dir = repo();
  const origin = tempDir("zelio-merge-origin-");
  git(origin, "init", "-q", "--bare");
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "-u", "origin", "main");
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
  db.setPullRequest(ticket.id, "https://github.com/example/repo/pull/12");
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

function board(root: string, ghCommand: string, runtime?: AgentRuntime) {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    ghCommand,
    mergePollMs: GH_INTERVAL_MS,
    ...(runtime ? { runtime } : {}),
  });
  return { db, app, token };
}

describe("watching a merge", () => {
  it("moves the ticket to done and retires its worktree and branch when the PR is merged", async () => {
    const root = repo();
    const gh = fakeGh(merged());
    const { db } = board(root, gh.command);
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);
    const branch = git(path, "branch", "--show-current").trim();

    await waitFor(
      () =>
        db.getTicket(ticket.id)?.state === "done" &&
        !existsSync(path) &&
        git(root, "branch", "--list", branch) === "",
      "the merge to be noticed",
    );

    // The checkout is gone from the disk and from git's own registry.
    expect(existsSync(path)).toBe(false);
    expect(git(root, "worktree", "list", "--porcelain")).not.toContain(path);
    // The branch goes too: no ending leaves a branch behind.
    expect(git(root, "branch", "--list", branch)).toBe("");

    const comment = db
      .listComments(ticket.id)
      .find((entry) => entry.author === "github" && entry.type === "system");
    expect(comment?.text).toContain("https://github.com/example/repo/pull/12");
    // The watcher asks about the state; it never treats `gh` as a merge tool.
    expect(gh.calls()[0]).toContain(`pr view ${ticket.pr_url}`);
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
      () =>
        db.getTicket(ticket.id)?.state === "done" &&
        !existsSync(path) &&
        git(root, "branch", "--list", `zelio/${ticket.id}`) === "",
      "the merge to settle after the transient close",
    );

    expect(db.getTicket(ticket.id)?.state).toBe("done");
    expect(existsSync(path)).toBe(false);
    expect(git(root, "branch", "--list", `zelio/${ticket.id}`)).toBe("");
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

describe("the recorded PR", () => {
  async function setup(script: string) {
    const root = repo();
    const gh = fakeGh(script);
    const db = new ZelioDb(":memory:");
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);
    const branch = git(path, "branch", "--show-current").trim();
    const watcher = new MergeWatcher({ db, root, ghCommand: gh.command });
    const expectPreserved = () => {
      expect(db.getTicket(ticket.id)?.state).toBe("review");
      expect(existsSync(join(path, ".git"))).toBe(true);
      expect(git(root, "branch", "--list", "--format=%(refname:short)", branch).trim()).toBe(
        branch,
      );
      expect(db.listComments(ticket.id)).toHaveLength(0);
    };
    return { root, gh, db, ticket, path, watcher, expectPreserved };
  }

  it.each([merged(), closed()])("ignores the checkout's other PR: %s", async (other) => {
    const ctx = await setup(`if [ "$3" = "https://github.com/example/repo/pull/12" ]; then
${open()}
else
${other}
fi`);
    await ctx.watcher.poll();
    await ctx.watcher.poll();
    ctx.expectPreserved();
    expect(ctx.gh.calls()).toHaveLength(2);
    expect(ctx.gh.calls().every((call) => call.startsWith(`pr view ${ctx.ticket.pr_url} `))).toBe(
      true,
    );
  });

  it.each([null, "", "   ", "main", "--help"])(
    "skips an unusable recorded URL: %s",
    async (url) => {
      const ctx = await setup(merged());
      ctx.db.setPullRequest(ctx.ticket.id, url);
      await ctx.watcher.poll();
      ctx.expectPreserved();
      expect(ctx.gh.calls()).toHaveLength(0);
    },
  );

  it("preserves the checkout when the recorded PR lookup fails", async () => {
    const ctx = await setup("exit 1");
    await ctx.watcher.poll();
    ctx.expectPreserved();
    expect(ctx.gh.calls()[0]).toContain(`pr view ${ctx.ticket.pr_url}`);
  });

  it.each([null, "https://github.com/example/repo/pull/99"])(
    "ignores a result after the URL becomes %s",
    async (url) => {
      const ctx = await setup(`while [ ! -f .gh-release ]; do sleep 0.01; done\n${merged()}`);
      const poll = ctx.watcher.poll();
      try {
        await waitFor(() => ctx.gh.calls().length === 1, "the lookup to start");
        ctx.db.setPullRequest(ctx.ticket.id, url);
      } finally {
        writeFileSync(join(ctx.path, ".gh-release"), "ready");
        await poll;
      }
      ctx.expectPreserved();
    },
  );

  it("requires close confirmations for the same recorded PR", async () => {
    const ctx = await setup(closed());
    await ctx.watcher.poll();
    ctx.db.setPullRequest(ctx.ticket.id, "https://github.com/example/repo/pull/99");
    await ctx.watcher.poll();
    ctx.expectPreserved();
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

  it("deletes the ticket, its history, its worktree and its branch", async () => {
    const root = repo();
    const gh = fakeGh(closed());
    const { db } = board(root, gh.command);
    const ticket = await inReview(db, root);
    const path = worktreePath(root, ticket.id);
    const branch = git(path, "branch", "--show-current").trim();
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

    // The checkout and branch follow the card: nothing on the board points at
    // them any more, so nothing should keep them alive.
    await waitFor(() => !existsSync(path), "the worktree to go away");
    await waitFor(() => git(root, "branch", "--list", branch) === "", "the branch to go away");
    expect(git(root, "worktree", "list", "--porcelain")).not.toContain(path);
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

/**
 * The board repairs a conflicted review card itself, once per main commit. The
 * fake `gh` only starts answering CONFLICTING once `.gh-base` exists, so the
 * test can set up the ticket's pushed work and main moving first.
 */
function conflictWhenReady(): string {
  return `if [ ! -f .gh-base ]; then
  printf '%s\\n' '{"state":"OPEN","url":"https://github.com/example/repo/pull/12","mergeable":"UNKNOWN","mergeStateStatus":"UNKNOWN","baseRefOid":"","headRefOid":""}'
  exit 0
fi
base=$(cat .gh-base)
printf '{"state":"OPEN","url":"https://github.com/example/repo/pull/12","mergeable":"CONFLICTING","mergeStateStatus":"DIRTY","baseRefOid":"%s","headRefOid":"deadbeef"}\\n' "$base"`;
}

/** The ticket's own work: committed and pushed, as it would be when reviewed. */
function ticketWork(root: string, ticketId: string): string {
  const path = worktreePath(root, ticketId);
  writeFileSync(join(path, "README.md"), "ticket change\n");
  git(path, "add", "README.md");
  git(path, "commit", "-qm", "feat: ticket change");
  git(path, "push", "-q", "-u", "origin", "HEAD");
  return path;
}

/** Main moves under the pull request, which is what makes the branch conflict. */
function moveMain(root: string, content = "main moved\n"): string {
  writeFileSync(join(root, "README.md"), content);
  git(root, "add", "README.md");
  git(root, "commit", "-qm", "main: move");
  git(root, "push", "-q", "origin", "main");
  return git(root, "rev-parse", "HEAD").trim();
}

/** A runtime that records where it ran and what it was asked, then does the merge. */
function fakeRuntime(work?: (cwd: string) => void) {
  const spawns: { cwd: string; prompt: string }[] = [];
  const runtime: AgentRuntime = {
    spawn(cwd: string, prompt: string): AgentRun {
      spawns.push({ cwd, prompt });
      return {
        aborted: false,
        abort() {},
        events: (async function* (): AsyncGenerator<AgentEvent> {
          yield {
            type: "tool_start",
            tool: "read",
            args: { path: "README.md" },
            label: "Reading README.md",
          };
          yield { type: "tool_end", tool: "read", isError: false };
          work?.(cwd);
          yield {
            type: "tool_start",
            tool: "bash",
            args: { command: "git merge main" },
            label: "Running git merge main",
          };
          yield { type: "tool_end", tool: "bash", isError: false };
          yield { type: "settled" };
          yield { type: "exit", code: 0, stderr: "", timedOut: false };
        })(),
      };
    },
  };
  return { runtime, spawns };
}

/** Merge main in the ticket's worktree, resolve the one conflict and push. */
function resolveConflict(cwd: string): void {
  try {
    git(cwd, "merge", "main");
  } catch {
    // The conflict is the point.
  }
  writeFileSync(join(cwd, "README.md"), "ticket change\nmain moved\n");
  git(cwd, "add", "README.md");
  git(cwd, "commit", "-qm", "merge main into the ticket branch");
  git(cwd, "push", "-q", "origin", "HEAD");
}

describe("a pull request that no longer merges", () => {
  it("starts one run in the ticket's worktree and records the detection once", async () => {
    const root = repoWithOrigin();
    const gh = fakeGh(conflictWhenReady());
    const { runtime, spawns } = fakeRuntime();
    const { db } = board(root, gh.command, runtime);
    const ticket = await inReview(db, root);
    const path = ticketWork(root, ticket.id);
    const base = moveMain(root);
    writeFileSync(join(path, ".gh-base"), `${base}\n`);

    const comments = () => db.listComments(ticket.id);
    await waitFor(
      () => comments().some((entry) => /merge conflict/i.test(entry.text)),
      "the conflict to be noticed",
    );

    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.cwd).toBe(path);
    // The prompt names the main commit the board saw, so the run has a target.
    expect(spawns[0]?.prompt).toContain(base);
    expect(spawns[0]?.prompt).toContain("git merge".replace("git ", ""));

    // The run that did nothing settles as a still-open conflict.
    await waitFor(
      () => comments().some((entry) => /still open/i.test(entry.text)),
      "the failed resolution to be recorded",
    );

    // Polls continue, but the same baseRefOid is not a second attempt.
    await new Promise((resolve) => setTimeout(resolve, GH_INTERVAL_MS * 5));
    expect(spawns).toHaveLength(1);
    expect(comments().filter((entry) => /now has a merge conflict/i.test(entry.text))).toHaveLength(
      1,
    );
    expect(db.getTicket(ticket.id)?.state).toBe("review");
  });

  it("records the run's own trace and the push when the merge lands", async () => {
    const root = repoWithOrigin();
    const gh = fakeGh(conflictWhenReady());
    const { runtime, spawns } = fakeRuntime(resolveConflict);
    const { db } = board(root, gh.command, runtime);
    const ticket = await inReview(db, root);
    const path = ticketWork(root, ticket.id);
    const base = moveMain(root);
    writeFileSync(join(path, ".gh-base"), `${base}\n`);

    await waitFor(
      () =>
        db
          .listComments(ticket.id)
          .some((entry) => entry.type === "system" && /resolved/i.test(entry.text)),
      "the resolution to be recorded",
    );

    const comments = db.listComments(ticket.id);
    const decisions = comments.filter((entry) => entry.type === "decision");
    expect(decisions).toHaveLength(1);
    // The digest is the run's trace, not a sentence the agent wrote.
    expect(decisions[0]?.text).toContain("README.md");
    expect(decisions[0]?.text).toContain("git merge main");

    const detected = comments.findIndex((entry) => /merge conflict/i.test(entry.text));
    const decision = comments.indexOf(decisions[0]!);
    const resolved = comments.findIndex(
      (entry) => entry.type === "system" && /resolved/i.test(entry.text),
    );
    expect(detected).toBeGreaterThanOrEqual(0);
    expect(decision).toBeGreaterThan(detected);
    expect(resolved).toBeGreaterThan(decision);

    // The card stays where the person is reviewing it.
    expect(db.getTicket(ticket.id)?.state).toBe("review");
    expect(existsSync(join(path, ".git"))).toBe(true);
    // A pushed merge commit, not a rebase: the branch has main as a parent.
    expect(git(path, "rev-list", "--parents", "-n", "1", "HEAD").trim().split(/\s+/)).toHaveLength(
      3,
    );
    expect(spawns).toHaveLength(1);
  });

  it("records the still-open conflict and waits for main to move again", async () => {
    const root = repoWithOrigin();
    const gh = fakeGh(conflictWhenReady());
    const { runtime, spawns } = fakeRuntime();
    const { db } = board(root, gh.command, runtime);
    const ticket = await inReview(db, root);
    const path = ticketWork(root, ticket.id);
    const base = moveMain(root);
    writeFileSync(join(path, ".gh-base"), `${base}\n`);

    await waitFor(
      () => db.listComments(ticket.id).some((entry) => /still open/i.test(entry.text)),
      "the failed resolution to be recorded",
    );

    const comments = db.listComments(ticket.id);
    // Nothing claims a fix: no system comment says the conflict was resolved.
    expect(comments.some((entry) => /resolved/i.test(entry.text))).toBe(false);
    expect(comments.filter((entry) => entry.type === "decision")).toHaveLength(1);
    expect(db.getTicket(ticket.id)?.state).toBe("review");

    // Same main commit: still one run, however many polls go by.
    await new Promise((resolve) => setTimeout(resolve, GH_INTERVAL_MS * 5));
    expect(spawns).toHaveLength(1);

    // Main moves again, so the next attempt is allowed.
    const next = moveMain(root, "main moved again\n");
    writeFileSync(join(path, ".gh-base"), `${next}\n`);
    await waitFor(() => spawns.length >= 2, "a new attempt once main moved");
    expect(spawns[1]?.cwd).toBe(path);
  });
});
