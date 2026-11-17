import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { ensureWorktree } from "../src/run/worktree.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7480;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

function setup() {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: PORT });
  return { db, token, app };
}

function seed(db: ZelioDb) {
  const ticket = db.createTicket({
    title: "Explain the change",
    goal: "Make the payment retry path clear",
    out_of_scope: "Changing the retry count",
    acceptance: "The retry path has a comment explaining the backoff",
    likely_files: ["src/payments/retry.ts"],
  });
  db.confirmTicket(ticket.id);
  return ticket;
}

function request(app: ReturnType<typeof createApp>, path: string, token: string, body?: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function awaitRuns(db: ZelioDb): Promise<void> {
  await vi
    .waitFor(
      () => {
        const running = db
          .listTickets()
          .filter((ticket) => db.latestAgentRun(ticket.id)?.state === "running");
        if (running.length > 0) throw new Error(`${running.length} ticket run(s) remain active`);
      },
      { timeout: 15_000, interval: 10 },
    )
    .catch(() => {});
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

function gitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-comments-repo-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

function recordingRuntime() {
  const calls: { cwd: string; prompt: string; options?: AgentSpawnOptions }[] = [];
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, options) {
      calls.push({ cwd, prompt, options });
      return {
        aborted: false,
        abort() {},
        events: (async function* () {
          yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
        })(),
      };
    },
  };
  return { calls, runtime };
}

describe("comments from the person", () => {
  it("lists the profiles a comment can mention", async () => {
    const { app, token } = setup();
    const response = await request(app, "/api/profiles", token);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { profiles: { name: string; thinking: string }[] };
    expect(body.profiles.map((profile) => profile.name)).toEqual([
      "developer",
      "reviewer",
      "tester",
      "assistant",
    ]);
    expect(body.profiles.find((profile) => profile.name === "reviewer")?.thinking).toBe("high");
  });

  it("stores a user comment and keeps its text", async () => {
    const { app, db, token } = setup();
    const ticket = seed(db);
    const response = await request(app, `/api/tickets/${ticket.id}/comments`, token, {
      text: "This looks right, thanks.",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { comment: { type: string; author: string } };
    expect(body.comment.type).toBe("comment");
    expect(body.comment.author).toBe("user");
    expect(db.listComments(ticket.id).map((comment) => comment.text)).toContain(
      "This looks right, thanks.",
    );
  });

  it("records the pull request a comment names on the ticket", async () => {
    const { app, db, token } = setup();
    const ticket = seed(db);
    const url = "https://github.com/malshaer03/zelio-cloud/pull/3";

    const response = await request(app, `/api/tickets/${ticket.id}/comments`, token, {
      text: `Opened it as PR: ${url}`,
    });

    expect(response.status).toBe(201);
    expect(db.getTicket(ticket.id)?.pr_url).toBe(url);
  });

  it("explains that a mention cannot start from Todo", async () => {
    const { app, db, token } = setup();
    const ticket = seed(db);
    const response = await request(app, `/api/tickets/${ticket.id}/comments`, token, {
      text: "@developer please explain the retry",
    });
    expect(response.status).toBe(201);
    const comments = db.listComments(ticket.id);
    expect(comments).toHaveLength(2);
    expect(comments[1]?.type).toBe("system");
    expect(comments[1]?.text).toContain("Mention runs start from Review");
  });

  it("refuses a comment without the board token", async () => {
    const { app, db } = setup();
    const ticket = seed(db);
    const response = await app.request(`http://${HOST}/api/tickets/${ticket.id}/comments`, {
      method: "POST",
      headers: { host: HOST, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
    });
    expect(response.status).toBe(401);
  });

  it("starts a reviewer on a review ticket without moving the card", async () => {
    const root = gitRepo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { calls, runtime } = recordingRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: root,
      runtime,
      mergePollMs: 0,
    });

    try {
      const ticket = seed(db);
      db.transition(ticket.id, "queued", { profile: "developer" });
      await ensureWorktree(root, ticket.id);
      db.transition(ticket.id, "in_progress");
      db.transition(ticket.id, "review");
      db.addComment({
        ticket_id: ticket.id,
        type: "system",
        author: "github",
        text: "Pull request opened: https://github.com/malshaer03/zelio/pull/70",
      });

      const response = await request(app, `/api/tickets/${ticket.id}/comments`, token, {
        text: "@reviewer please take a quick look and leave comments on the PR",
      });

      expect(response.status).toBe(201);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.options?.thinking).toBe("high");
      expect(calls[0]?.options?.systemPrompt).toContain("reviewer profile");
      expect(calls[0]?.options?.systemPrompt).toContain("on the pull request");
      expect(calls[0]?.prompt).toContain("https://github.com/malshaer03/zelio/pull/70");
      expect(db.getTicket(ticket.id)?.state).toBe("review");
      expect(db.latestAgentRun(ticket.id)).not.toBeNull();

      const bare = await request(app, `/api/tickets/${ticket.id}/comments`, token, {
        text: "@developer",
      });
      expect(bare.status).toBe(201);
      expect(calls).toHaveLength(1);
      expect(db.getTicket(ticket.id)?.state).toBe("review");
      expect(db.listComments(ticket.id).at(-1)?.text).toContain(
        "no question or instruction to act on",
      );

      // The run settles asynchronously after the request returns. Closing the
      // database first leaves its finish path writing to a closed handle.
      await vi.waitFor(
        () => {
          const run = db.latestAgentRun(ticket.id);
          if (!run || run.state === "running")
            throw new Error("the reviewer run is still in flight");
        },
        { timeout: 15_000, interval: 10 },
      );
    } finally {
      await awaitRuns(db);
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("runs @reviewer on the planner's setup, not the reviewer profile", async () => {
    const root = gitRepo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { calls, runtime } = recordingRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: root,
      runtime,
      mergePollMs: 0,
      listModels: async () => ({ models: ["opus", "sonnet", "haiku"], error: null }),
    });

    try {
      db.setBoardSettings({
        plannerHarness: "claude",
        plannerModel: "sonnet",
        plannerThinking: "low",
      });
      // A stale reviewer profile must not decide anything any more.
      db.updateProfile("reviewer", { harness: "codex", model: "gpt-x", thinking: "max" });
      const ticket = seed(db);
      db.transition(ticket.id, "queued", { profile: "developer" });
      await ensureWorktree(root, ticket.id);
      db.transition(ticket.id, "in_progress");
      db.transition(ticket.id, "review");

      const response = await request(app, `/api/tickets/${ticket.id}/comments`, token, {
        text: "@reviewer look at the retry path",
      });

      expect(response.status).toBe(201);
      await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 15_000 });
      expect(calls[0]?.options).toMatchObject({
        command: "claude",
        model: "sonnet",
        thinking: "low",
      });
      await vi.waitFor(
        () => {
          const run = db.latestAgentRun(ticket.id);
          if (!run || run.state === "running")
            throw new Error("the reviewer run is still in flight");
        },
        { timeout: 15_000, interval: 10 },
      );
    } finally {
      await awaitRuns(db);
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("gives a blocked developer the unblock instruction and the original acceptance", async () => {
    const root = gitRepo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { calls, runtime } = recordingRuntime();
    let runFinished = false;
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: root,
      runtime,
      mergePollMs: 0,
      onRunsChange: (count) => {
        runFinished = count === 0;
      },
    });
    const ticket = seed(db);

    try {
      db.transition(ticket.id, "queued", { profile: "developer" });
      await ensureWorktree(root, ticket.id);
      db.transition(ticket.id, "in_progress");
      db.transition(ticket.id, "blocked");

      const response = await request(app, `/api/tickets/${ticket.id}/comments`, token, {
        text: "@developer use the existing helper and continue the ticket",
      });

      expect(response.status).toBe(201);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.prompt).toContain("use the existing helper and continue the ticket");
      expect(calls[0]?.prompt).toContain(
        "continue implementing the original ticket and its acceptance criteria",
      );
      expect(calls[0]?.options?.systemPrompt).toContain("an acknowledgement is not completion");
      expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
      await vi.waitFor(
        () => {
          expect(runFinished).toBe(true);
          expect(
            db
              .listComments(ticket.id)
              .some((comment) => comment.text.startsWith("Execution needs attention:")),
          ).toBe(true);
        },
        { timeout: 15_000, interval: 10 },
      );
      expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
      expect(db.listComments(ticket.id).some((comment) => comment.type === "blocker")).toBe(false);
      expect(db.latestAgentRun(ticket.id)).toMatchObject({ attempt: 2, state: "stalled" });
      expect(calls).toHaveLength(2);
      expect(calls[1]?.prompt).toContain("use the existing helper and continue the ticket");
      expect(calls[1]?.prompt).toContain("ended without an accepted status");
      expect(calls[1]?.prompt).toContain("Worktree and commits are preserved");
    } finally {
      if (calls.length) {
        await vi.waitFor(() => expect(runFinished).toBe(true), { timeout: 15_000, interval: 10 });
      }
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("gives the reviewer a pull request only a done comment names", async () => {
    const root = gitRepo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { calls, runtime } = recordingRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: root,
      runtime,
      mergePollMs: 0,
    });

    try {
      const ticket = seed(db);
      db.transition(ticket.id, "queued", { profile: "developer" });
      await ensureWorktree(root, ticket.id);
      db.transition(ticket.id, "in_progress");
      db.transition(ticket.id, "review");
      // An agent that opened the PR outside the ticket worktree reports it here,
      // and no system comment exists for the manager to have written.
      db.addComment({
        ticket_id: ticket.id,
        type: "done",
        author: "agent",
        text: "Implemented it; PR: https://github.com/malshaer03/zelio-cloud/pull/3",
      });

      const response = await request(app, `/api/tickets/${ticket.id}/comments`, token, {
        text: "@reviewer look at the pull request",
      });

      expect(response.status).toBe(201);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.prompt).toContain("https://github.com/malshaer03/zelio-cloud/pull/3");

      await vi.waitFor(
        () => {
          const run = db.latestAgentRun(ticket.id);
          if (!run || run.state === "running")
            throw new Error("the reviewer run is still in flight");
        },
        { timeout: 15_000, interval: 10 },
      );
    } finally {
      await awaitRuns(db);
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
