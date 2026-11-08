import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { ensureWorktree } from "../src/run/worktree.js";
import { createApp } from "../src/server/app.js";
import { generateToken, loadOrCreateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

async function* idleEvents() {
  yield { type: "settled" as const };
  yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
}

/** A run that starts and settles immediately, so HTTP tests never spawn pi. */
function idleRuntime(): AgentRuntime {
  return {
    spawn() {
      return { aborted: false, abort() {}, events: idleEvents() };
    },
  };
}

/**
 * A run that holds its ticket token and waits, so a test can delete the ticket
 * while the process is still live and then try the token it was given.
 */
function gatedRuntime() {
  let release: (() => void) | undefined;
  let aborted = false;
  let env: Record<string, string> = {};

  const runtime: AgentRuntime = {
    spawn(_cwd, _prompt, options: AgentSpawnOptions = {}) {
      env = options.env ?? {};
      return {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          release?.();
        },
        events: (async function* (): AsyncGenerator<AgentEvent> {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          yield { type: "exit", code: null, stderr: "", timedOut: false };
        })(),
      };
    },
  };

  return { runtime, env: () => env, ready: () => typeof release === "function" };
}

function setup(repoRoot?: string) {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: PORT, repoRoot, runtime: idleRuntime() });
  return { db, token, app };
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function gitRepo(): string {
  const dir = tempDir("zelio-start-");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

/** A repo whose `main` is already pushed, because retiring deletes a remote ref. */
function gitRepoWithOrigin(): string {
  const dir = gitRepo();
  const origin = tempDir("zelio-origin-");
  execFileSync("git", ["-C", origin, "init", "-q", "--bare"], { env: GIT_ENV });
  gitAt(dir, "remote", "add", "origin", origin);
  gitAt(dir, "push", "-q", "-u", "origin", "main");
  return dir;
}

function gitAt(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

/** What `origin` would print, as the acceptance reads it. */
function remoteHeads(root: string): string[] {
  return gitAt(root, "ls-remote", "--heads", "origin")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t")[1] ?? "");
}

/** A ticket with a checkout and a pushed branch, waiting in review. */
async function inReview(db: ZelioDb, root: string) {
  const ticket = queued(db);
  await ensureWorktree(root, ticket.id);
  db.transition(ticket.id, "in_progress");
  return db.transition(ticket.id, "review");
}

/** Commit inside the ticket's checkout and push its branch to origin. */
function pushTicketBranch(root: string, ticketId: string): string {
  const path = join(root, ".zelio", "worktrees", ticketId);
  writeFileSync(join(path, "work.txt"), "the ticket's work\n");
  gitAt(path, "add", ".");
  gitAt(path, "commit", "-qm", "feat: the ticket's work");
  gitAt(path, "push", "-q", "-u", "origin", `zelio/${ticketId}`);
  return gitAt(path, "rev-parse", "HEAD").trim();
}

function gitBranch(path: string): string {
  return execFileSync("git", ["-C", path, "branch", "--show-current"], {
    encoding: "utf8",
  }).trim();
}
function waitForRun(db: ZelioDb, ticketId: string) {
  return vi.waitFor(
    () => {
      const run = db.latestAgentRun(ticketId);
      if (!run || run.state === "running") {
        throw new Error(`run for ${ticketId} never settled`);
      }
      return run;
    },
    { timeout: 15_000, interval: 10 },
  );
}

/** A ticket that has passed the spec gate and is waiting for a slot. */
function queued(db: ZelioDb, title = "Add email digests") {
  const ticket = db.createTicket({
    title,
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    likely_files: ["src/digest/"],
  });
  db.confirmTicket(ticket.id);
  return db.transition(ticket.id, "queued", { profile: "developer" });
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function call(
  app: ReturnType<typeof createApp>,
  path: string,
  token?: string,
  headers: Record<string, string> = {},
) {
  return app.request(`http://${HOST}${path}`, {
    headers: {
      host: HOST,
      origin: ORIGIN,
      ...(token ? { "x-zelio-token": token } : {}),
      ...headers,
    },
  });
}

/** Mutations carry no origin-sensitive header of their own, so set it here. */
function post(
  app: ReturnType<typeof createApp>,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
      ...(token ? { "x-zelio-token": token } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** A delete carries the token and origin, and no body of its own. */
function remove(app: ReturnType<typeof createApp>, path: string, token?: string) {
  return app.request(`http://${HOST}${path}`, {
    method: "DELETE",
    headers: {
      host: HOST,
      origin: ORIGIN,
      ...(token ? { "x-zelio-token": token } : {}),
    },
  });
}

describe("local server guard", () => {
  it("refuses a request with no token", async () => {
    const { app } = setup();
    const response = await call(app, "/api/tickets");
    expect(response.status).toBe(401);
  });

  it("refuses a wrong token", async () => {
    const { app, token } = setup();
    const response = await call(app, "/api/tickets", `${token}x`);
    expect(response.status).toBe(401);
  });

  it("refuses a foreign origin so no web page can drive the agent", async () => {
    const { app, token } = setup();
    const response = await call(app, "/api/tickets", token, { origin: "https://evil.example" });
    expect(response.status).toBe(403);
  });

  it("refuses a foreign host so DNS rebinding doesn't reach it", async () => {
    const { app, token } = setup();
    const response = await call(app, "/api/tickets", token, { host: "attacker.example" });
    expect(response.status).toBe(403);
  });

  it("serves the board with a good token and no origin (a programmatic client)", async () => {
    const { app, token } = setup();
    const response = await app.request(`http://${HOST}/api/tickets`, {
      headers: { host: HOST, "x-zelio-token": token },
    });
    expect(response.status).toBe(200);
  });
  it("serves the board document without a token so a reload isn't a 401 wall", async () => {
    const webRoot = mkdtempSync(join(tmpdir(), "zelio-web-"));
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>zelio</title>");
    const db = new ZelioDb(":memory:");
    const app = createApp({ db, token: generateToken(), port: PORT, webRoot });

    const page = await call(app, "/");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("zelio");

    // The document is public; the data behind it is not.
    const api = await call(app, "/api/tickets");
    expect(api.status).toBe(401);

    rmSync(webRoot, { recursive: true, force: true });
  });
});

// A per-launch token invalidated every open tab on restart, and the token is
// stripped from the URL after the first load, so there was no way back.
describe("token on disk", () => {
  it("survives a restart and stays owner-only", () => {
    const dir = mkdtempSync(join(tmpdir(), "zelio-token-"));

    const first = loadOrCreateToken(dir);
    const second = loadOrCreateToken(dir);

    expect(second).toBe(first);
    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(statSync(join(dir, "token")).mode & 0o777).toBe(0o600);

    rmSync(dir, { recursive: true, force: true });
  });
});

describe("tickets over HTTP", () => {
  let ctx: ReturnType<typeof setup>;

  beforeEach(() => {
    ctx = setup();
  });

  it("creates a proposed card and keeps it off the board's todo column until confirmed", async () => {
    const created = await post(ctx.app, "/api/tickets", ctx.token);
    // POST without a body is refused rather than creating an empty card.
    expect(created.status).toBe(400);

    const response = await post(ctx.app, "/api/tickets", ctx.token, { title: "Add email digests" });

    expect(response.status).toBe(201);
    const body = (await response.json()) as { ticket: { state: string; title: string } };
    expect(body.ticket.state).toBe("proposed");
    expect(body.ticket.title).toBe("Add email digests");
  });

  it("refuses to confirm a card whose spec isn't checkable", async () => {
    const ticket = ctx.db.createTicket({ title: "Add email digests" });
    const response = await post(ctx.app, `/api/tickets/${ticket.id}/confirm`, ctx.token);

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("spec is incomplete");
  });

  it("refuses a start that skipped the queue", async () => {
    const ticket = ctx.db.createTicket({
      title: "Add email digests",
      goal: "One digest per thread per day",
      out_of_scope: "Per-user frequency",
      acceptance: "3 comments produce 1 digest with 3 rows",
      likely_files: ["src/digest/"],
    });
    ctx.db.confirmTicket(ticket.id);

    const response = await post(ctx.app, `/api/tickets/${ticket.id}/transition`, ctx.token, {
      to: "in_progress",
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("only a queued ticket can start");
  });
});

describe("live board", () => {
  it("pushes a content-free tick and the snapshot carries the new ticket", async () => {
    const { db, app, token } = setup();

    const response = await app.request(`http://${HOST}/api/ticks?t=${encodeURIComponent(token)}`, {
      headers: { host: HOST, origin: ORIGIN },
    });
    expect(response.status).toBe(200);

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";

    // Wait for the hello frame so the subscription is definitely live.
    while (!buffered.includes("event: hello")) {
      // Reading a stream in order is the whole test; parallel reads would race.
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await reader.read();
      if (done) throw new Error("stream closed before hello");
      buffered += decoder.decode(value, { stream: true });
    }

    db.createTicket({ title: "Add email digests" });

    const deadline = Date.now() + 5000;
    while (!buffered.includes("event: tick") && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
    }
    await reader.cancel();

    expect(buffered).toContain("event: tick");
    // The tick is content-free. The title only exists in the snapshot.
    expect(buffered).not.toContain("Add email digests");
    expect(buffered).toMatch(/"rev":\d+/);

    const snapshot = await app.request(`http://${HOST}/api/snapshot`, {
      headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
    });
    const body = (await snapshot.json()) as { tickets: Array<{ title: string }> };
    expect(body.tickets.map((ticket) => ticket.title)).toContain("Add email digests");
  });
});

describe("turn status", () => {
  /**
   * The panel's status line is only as honest as the snapshot it reads: it must
   * carry the label the tool event produced and then clear itself, or a finished
   * turn leaves "Reading app.ts" on screen forever.
   */
  it("carries a tool label in the snapshot and clears it when the turn ends", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    let release: (() => void) | undefined;

    const app = createApp({
      db,
      token,
      port: PORT,
      // The status line is the subject; the index is noise here.
      index: async () => {
        throw new Error("git is missing");
      },
      plan: async (_messages, _brief, _draft, _board, onStatus) => {
        onStatus?.({
          label: "Reading src/server/app.ts",
          tool: "read",
          actions: [
            {
              id: "action-1",
              tool: "read",
              name: "Read",
              detail: "src/server/app.ts",
              label: "Reading src/server/app.ts",
              state: "running",
              startedAt: Date.now(),
            },
          ],
        });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        onStatus?.({ label: "Thinking", tool: null, actions: [] });
        return { reply: "ok", questions: [], cards: [] };
      },
    });

    const snapshot = async () => {
      const response = await app.request(`http://${HOST}/api/snapshot`, {
        headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
      });
      return (await response.json()) as {
        turnStatus: {
          label?: string;
          tool?: string | null;
          startedAt?: number;
          actions?: Array<Record<string, unknown>>;
        } | null;
      };
    };

    const turn = post(app, "/api/orchestrator/messages", token, { text: "read the app" });

    const running = await vi.waitFor(
      async () => {
        const body = await snapshot();
        if (body.turnStatus?.label !== "Reading src/server/app.ts") {
          throw new Error("the tool label has not arrived yet");
        }
        return body.turnStatus;
      },
      { timeout: 15_000, interval: 10 },
    );

    // The planner's trace is on the same status, so the wizard and the panel
    // fold the same rows instead of growing a second vocabulary.
    expect(running.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Read", detail: "src/server/app.ts" }),
      ]),
    );
    // The turn's clock rides the status: a page that joins late still counts
    // the turn instead of restarting at zero.
    expect(running.startedAt).toEqual(expect.any(Number));

    release?.();
    expect((await turn).status).toBe(200);

    await vi.waitFor(
      async () => {
        const body = await snapshot();
        if (body.turnStatus !== null) throw new Error("the turn status has not cleared yet");
      },
      { timeout: 15_000, interval: 10 },
    );
  });
});

describe("starting a ticket", () => {
  /**
   * The worktree is the ticket's claim to a place to work. Starting before it
   * exists would put a card in `in_progress` with nowhere to run, so the order
   * matters as much as the outcome.
   */
  it("gives the ticket its worktree before the state moves", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ticket: { state: string; branch: string };
      worktree: { path: string; branch: string; created: boolean };
    };
    expect(body.ticket.state).toBe("in_progress");
    expect(body.worktree).toEqual({
      path: join(repoRoot, ".zelio", "worktrees", ticket.id),
      branch: "feat/add-email-digests",
      created: true,
    });
    expect(body.ticket.branch).toBe("feat/add-email-digests");
    expect(db.getTicket(ticket.id)?.branch).toBe("feat/add-email-digests");
    expect(existsSync(join(body.worktree.path, "README.md"))).toBe(true);
  });

  it("keeps the ticket queued, with no worktree, when it cannot get one", async () => {
    const repoRoot = tempDir("zelio-not-a-repo-");
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; kind: string };
    expect(body.kind).toBe("not-a-repo");
    expect(body.error).toContain("not a git repository");
    expect(db.getTicket(ticket.id)?.state).toBe("queued");
    expect(existsSync(join(repoRoot, ".zelio"))).toBe(false);
  });

  it("does not create a worktree for a start it refuses", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    // Confirmed, but never queued: a start is not allowed from `todo`.
    const ticket = db.createTicket({
      title: "Add email digests",
      goal: "One digest per thread per day",
      out_of_scope: "Per-user frequency",
      acceptance: "3 comments produce 1 digest with 3 rows",
      likely_files: ["src/digest/"],
    });
    db.confirmTicket(ticket.id);

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("only a queued ticket can start");
    expect(existsSync(join(repoRoot, ".zelio", "worktrees"))).toBe(false);
  });

  it("reuses the worktree of a ticket sent back from review", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);
    const start = `/api/tickets/${ticket.id}/transition`;

    const first = await post(app, start, token, { to: "in_progress" });
    const firstBody = (await first.json()) as { worktree: { path: string; branch: string } };
    await waitForRun(db, ticket.id);
    await post(app, start, token, { to: "review" });
    const again = await post(app, start, token, { to: "in_progress" });

    expect(again.status).toBe(200);
    const body = (await again.json()) as {
      ticket: { state: string; branch: string };
      worktree: { path: string; branch: string; created: boolean };
    };
    expect(body.ticket.state).toBe("in_progress");
    expect(body.worktree.path).toBe(firstBody.worktree.path);
    expect(body.worktree.branch).toBe(firstBody.worktree.branch);
    expect(body.ticket.branch).toBe(firstBody.worktree.branch);
    expect(body.worktree.created).toBe(false);
  });

  it("starts two tickets with the same title on two branches", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    const first = queued(db, "Add title search to the board");
    const second = queued(db, "Add title search to the board");
    const start = (id: string) =>
      post(app, `/api/tickets/${id}/transition`, token, { to: "in_progress" });

    const one = await start(first.id);
    await waitForRun(db, first.id);
    const two = await start(second.id);

    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    const oneBody = (await one.json()) as { worktree: { path: string; branch: string } };
    const twoBody = (await two.json()) as { worktree: { path: string; branch: string } };
    expect(oneBody.worktree.branch).toBe("feat/add-title-search-to-the-board");
    expect(twoBody.worktree.branch).toBe(`feat/add-title-search-to-the-board-${second.id}`);
    expect(gitBranch(oneBody.worktree.path)).toBe(oneBody.worktree.branch);
    expect(gitBranch(twoBody.worktree.path)).toBe(twoBody.worktree.branch);
    expect(
      execFileSync("git", ["-C", repoRoot, "branch", "--list", "zelio/*"], { encoding: "utf8" }),
    ).toBe("");
  });

  it("records the branch an older id-derived checkout is actually on", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);
    mkdirSync(join(repoRoot, ".zelio", "worktrees"), { recursive: true });
    execFileSync(
      "git",
      ["-C", repoRoot, "worktree", "add", "-b", `zelio/${ticket.id}`, path, "main"],
      { env: GIT_ENV, encoding: "utf8" },
    );

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });

    expect(response.status).toBe(200);
    expect(db.getTicket(ticket.id)?.branch).toBe(`zelio/${ticket.id}`);
    expect(
      execFileSync("git", ["-C", path, "branch", "--show-current"], { encoding: "utf8" }).trim(),
    ).toBe(`zelio/${ticket.id}`);
  });
});

describe("deleting a ticket", () => {
  it("removes the card with its comments and answers 404 for it afterwards", async () => {
    const { db, app, token } = setup();
    const ticket = queued(db);
    db.addComment({ ticket_id: ticket.id, type: "comment", author: "user", text: "thanks" });
    expect(db.listComments(ticket.id)).toHaveLength(1);

    const removed = await remove(app, `/api/tickets/${ticket.id}`, token);

    expect(removed.status).toBe(200);
    const detail = await call(app, `/api/tickets/${ticket.id}`, token);
    expect(detail.status).toBe(404);
    expect(db.listComments(ticket.id)).toEqual([]);

    const board = await call(app, "/api/tickets", token);
    const body = (await board.json()) as { tickets: { id: string }[] };
    expect(body.tickets.some((row) => row.id === ticket.id)).toBe(false);
  });

  it("answers 404 for an id the board never had", async () => {
    const { db, app, token } = setup();

    const removed = await remove(app, "/api/tickets/T-does-not-exist", token);

    expect(removed.status).toBe(404);
    expect(db.listTickets()).toEqual([]);
  });

  it("retires the checkout and the pushed branch on origin, and keeps the local branch", async () => {
    const repoRoot = gitRepoWithOrigin();
    const { db, app, token } = setup(repoRoot);
    const ticket = await inReview(db, repoRoot);
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);
    pushTicketBranch(repoRoot, ticket.id);
    expect(remoteHeads(repoRoot)).toContain(`refs/heads/zelio/${ticket.id}`);

    const removed = await remove(app, `/api/tickets/${ticket.id}`, token);

    expect(removed.status).toBe(200);
    expect(db.getTicket(ticket.id)).toBeNull();
    expect(existsSync(path)).toBe(false);
    expect(gitAt(repoRoot, "worktree", "list", "--porcelain")).not.toContain(path);
    expect(remoteHeads(repoRoot)).not.toContain(`refs/heads/zelio/${ticket.id}`);
    // The local branch is the record of what the ticket did.
    expect(gitAt(repoRoot, "branch", "--list", `zelio/${ticket.id}`)).toContain(
      `zelio/${ticket.id}`,
    );
  });

  it("still answers 200 when the repo has no origin remote", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    const ticket = await inReview(db, repoRoot);
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);

    const removed = await remove(app, `/api/tickets/${ticket.id}`, token);

    expect(removed.status).toBe(200);
    expect(db.getTicket(ticket.id)).toBeNull();
    expect(existsSync(path)).toBe(false);
    expect(gitAt(repoRoot, "branch", "--list", `zelio/${ticket.id}`)).toContain(
      `zelio/${ticket.id}`,
    );
  });

  it("still answers 200 when the checkout was already removed by hand", async () => {
    const repoRoot = gitRepoWithOrigin();
    const { db, app, token } = setup(repoRoot);
    const ticket = await inReview(db, repoRoot);
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);
    pushTicketBranch(repoRoot, ticket.id);
    gitAt(repoRoot, "worktree", "remove", "--force", path);

    const removed = await remove(app, `/api/tickets/${ticket.id}`, token);

    expect(removed.status).toBe(200);
    expect(db.getTicket(ticket.id)).toBeNull();
    expect(existsSync(join(repoRoot, ".zelio", "worktrees", ticket.id))).toBe(false);
    expect(remoteHeads(repoRoot)).not.toContain(`refs/heads/zelio/${ticket.id}`);
  });

  it("gives a deleted ticket's old run token nothing to claim", async () => {
    const repoRoot = gitRepo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const gated = gatedRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime: gated.runtime });

    const ticket = queued(db);
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);
    await vi.waitFor(
      () => {
        if (!gated.env().ZELIO_TICKET_TOKEN || !gated.ready()) {
          throw new Error("the run never got its token");
        }
      },
      { timeout: 15_000, interval: 10 },
    );
    const runToken = gated.env().ZELIO_TICKET_TOKEN ?? "";

    expect((await remove(app, `/api/tickets/${ticket.id}`, token)).status).toBe(200);

    const claimed = await post(
      app,
      `/api/tickets/${ticket.id}/status`,
      undefined,
      { to: "review" },
      { "x-zelio-ticket-token": runToken },
    );
    expect(claimed.status).toBeGreaterThanOrEqual(400);
    expect(claimed.status).toBeLessThan(500);
    expect(db.getTicket(ticket.id)).toBeNull();
  });
});

describe("finishing and parking a ticket", () => {
  /**
   * Done is the ticket leaving the board, so the checkout and the branch on
   * origin go with it. The local branch stays as the record of the work.
   */
  it("retires the checkout and the pushed branch when a review card is done", async () => {
    const repoRoot = gitRepoWithOrigin();
    const { db, app, token } = setup(repoRoot);
    const ticket = await inReview(db, repoRoot);
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);
    // The branch landed on main, which is the ordinary done path.
    const head = pushTicketBranch(repoRoot, ticket.id);
    gitAt(repoRoot, "merge", "--ff-only", head);
    gitAt(repoRoot, "push", "-q", "origin", "main");

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "done" });

    expect(response.status).toBe(200);
    expect(db.getTicket(ticket.id)?.state).toBe("done");
    expect(existsSync(path)).toBe(false);
    expect(gitAt(repoRoot, "worktree", "list", "--porcelain")).not.toContain(path);
    expect(remoteHeads(repoRoot)).not.toContain(`refs/heads/zelio/${ticket.id}`);
    expect(gitAt(repoRoot, "branch", "--list", `zelio/${ticket.id}`)).toContain(
      `zelio/${ticket.id}`,
    );
  });

  it("retires a pushed branch that was never merged when a review card is done", async () => {
    const repoRoot = gitRepoWithOrigin();
    const { db, app, token } = setup(repoRoot);
    const ticket = await inReview(db, repoRoot);
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);
    pushTicketBranch(repoRoot, ticket.id);

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "done" });

    expect(response.status).toBe(200);
    expect(db.getTicket(ticket.id)?.state).toBe("done");
    expect(existsSync(path)).toBe(false);
    expect(remoteHeads(repoRoot)).not.toContain(`refs/heads/zelio/${ticket.id}`);
    // Nothing merged, so main is untouched and the local branch is the record.
    expect(gitAt(repoRoot, "branch", "--list", `zelio/${ticket.id}`)).toContain(
      `zelio/${ticket.id}`,
    );
  });

  it("keeps the checkout and the branch on origin when an in-progress card is blocked", async () => {
    const repoRoot = gitRepoWithOrigin();
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);
    await ensureWorktree(repoRoot, ticket.id);
    pushTicketBranch(repoRoot, ticket.id);
    db.transition(ticket.id, "in_progress");

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "blocked",
      blocker_kind: "decision",
      blocker_reason: "the token gate rejects the new endpoint",
    });

    expect(response.status).toBe(200);
    expect(db.getTicket(ticket.id)?.state).toBe("blocked");
    expect(existsSync(join(path, ".git"))).toBe(true);
    expect(remoteHeads(repoRoot)).toContain(`refs/heads/zelio/${ticket.id}`);
  });

  it("keeps the checkout and the branch on origin when an in-progress card is cancelled", async () => {
    const repoRoot = gitRepoWithOrigin();
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);
    await ensureWorktree(repoRoot, ticket.id);
    pushTicketBranch(repoRoot, ticket.id);
    db.transition(ticket.id, "in_progress");

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "cancelled",
    });

    expect(response.status).toBe(200);
    expect(db.getTicket(ticket.id)?.state).toBe("cancelled");
    expect(existsSync(join(path, ".git"))).toBe(true);
    expect(remoteHeads(repoRoot)).toContain(`refs/heads/zelio/${ticket.id}`);
  });
});

describe("pairing route", () => {
  it("returns a QR and a one-time link from the live tunnel", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      runtime: idleRuntime(),
      phone: {
        pair: () => ({
          url: "https://api.test/#/pair?board=f9f4f4cd-9430-44fd-aa8a-e24a1949946d&code=code-1",
          expiresAt: new Date(0).toISOString(),
        }),
      },
    });

    const response = await post(app, "/api/cloud/pair", token, {});
    expect(response.status).toBe(200);
    const body = (await response.json()) as { url: string; qr: string; expiresAt: string };
    expect(body.url).toContain("/#/pair?board=");
    expect(body.qr).toMatch(/^data:image\/png;base64,/);
    expect(body.expiresAt).toBe(new Date(0).toISOString());
  });

  it("says the tunnel is offline instead of minting a code nobody can redeem", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      runtime: idleRuntime(),
      phone: { pair: () => null },
    });

    const response = await post(app, "/api/cloud/pair", token, {});
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "tunnel_offline" });
  });
});
