import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type NewTicket, type Ticket } from "../src/db/db.js";
import type { AgentEvent, AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7460;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];

function tempDir(prefix = "zelio-queue-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repo(): string {
  const dir = tempDir("zelio-queue-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function post(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown = {}) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function put(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "PUT",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function spec(title: string): NewTicket {
  return {
    title,
    goal: `Finish ${title}`,
    out_of_scope: "Everything else",
    acceptance: `${title} passes its check`,
    likely_files: ["README.md"],
  };
}

function ticket(db: ZelioDb, title: string): Ticket {
  return db.createTicket(spec(title));
}

async function confirm(app: ReturnType<typeof createApp>, token: string, id: string) {
  const response = await post(app, `/api/tickets/${id}/confirm`, token);
  expect(response.status).toBe(200);
  return (await response.json()) as { ticket: Ticket };
}

async function transition(
  app: ReturnType<typeof createApp>,
  token: string,
  id: string,
  body: unknown,
) {
  return post(app, `/api/tickets/${id}/transition`, token, body);
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`${label} never happened`);
    },
    { timeout: 15_000, interval: 10 },
  );
}

function controlledEvents(state: {
  aborted: boolean;
  release?: () => void;
}): AsyncGenerator<AgentEvent> {
  return (async function* () {
    yield {
      type: "tool_start",
      tool: "read",
      args: { path: "README.md" },
      label: "Reading README.md",
    };
    await new Promise<void>((resolve) => {
      state.release = resolve;
      if (state.aborted) resolve();
    });
    yield { type: "exit", code: null, stderr: "", timedOut: false };
  })();
}

/** Each run waits until the test cancels or settles it. */
function controlledRuntime() {
  const spawned: { aborted: boolean; release?: () => void }[] = [];
  const runtime: AgentRuntime = {
    spawn() {
      const state = { aborted: false, release: undefined as (() => void) | undefined };
      spawned.push(state);
      return {
        get aborted() {
          return state.aborted;
        },
        abort() {
          state.aborted = true;
          state.release?.();
        },
        events: controlledEvents(state),
      };
    },
  };
  return { runtime, spawned };
}

describe("allocating ticket runs", () => {
  it("starts a ticket queued through the transition endpoint", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const control = controlledRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: repo(),
      runtime: control.runtime,
      maxRunning: 1,
    });
    const queuedTicket = ticket(db, "Manually queued");
    db.confirmTicket(queuedTicket.id);

    const queued = await transition(app, token, queuedTicket.id, { to: "queued" });
    expect(queued.status).toBe(200);
    expect(db.getTicket(queuedTicket.id)?.state).toBe("in_progress");
    expect(control.spawned).toHaveLength(1);
    expect(db.latestAgentRun(queuedTicket.id)?.state).toBe("running");

    await transition(app, token, queuedTicket.id, { to: "cancelled" });
  });

  it("starts confirmed work up to the cap, queues the rest, and fills freed slots", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const control = controlledRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: repo(),
      runtime: control.runtime,
      maxRunning: 2,
    });

    const first = ticket(db, "First ticket");
    const second = ticket(db, "Second ticket");
    const third = ticket(db, "Third ticket");

    const firstConfirmed = await confirm(app, token, first.id);
    const secondConfirmed = await confirm(app, token, second.id);
    const thirdConfirmed = await confirm(app, token, third.id);

    // Confirming is permission to run, not a Start button.
    expect(firstConfirmed.ticket.state).toBe("in_progress");
    expect(secondConfirmed.ticket.state).toBe("in_progress");
    expect(thirdConfirmed.ticket.state).toBe("queued");
    expect(control.spawned).toHaveLength(2);
    expect(db.latestAgentRun(first.id)?.state).toBe("running");
    expect(db.latestAgentRun(second.id)?.state).toBe("running");
    expect(db.latestAgentRun(third.id)).toBeNull();

    // Finishing one run frees a slot for the queued ticket.
    const reviewed = await transition(app, token, first.id, { to: "review" });
    expect(reviewed.status).toBe(200);
    await waitFor(
      () =>
        db.getTicket(third.id)?.state === "in_progress" &&
        db.latestAgentRun(third.id)?.state === "running",
      "the queued ticket to start",
    );
    expect(control.spawned).toHaveLength(3);
    expect(db.getTicket(first.id)?.state).toBe("review");
    expect(db.getTicket(second.id)?.state).toBe("in_progress");

    // A manual start cannot jump the cap either.
    const fourth = ticket(db, "Fourth ticket");
    const fourthConfirmed = await confirm(app, token, fourth.id);
    expect(fourthConfirmed.ticket.state).toBe("queued");
    const forced = await transition(app, token, fourth.id, { to: "in_progress" });
    expect(forced.status).toBe(409);
    expect(db.getTicket(fourth.id)?.state).toBe("queued");
    expect(control.spawned).toHaveLength(3);

    // Cancel frees a slot just like review does.
    await transition(app, token, third.id, { to: "cancelled" });
    await waitFor(
      () => db.getTicket(fourth.id)?.state === "in_progress",
      "the fourth ticket to take the cancelled slot",
    );
    expect(db.getTicket(third.id)?.state).toBe("cancelled");
    expect(control.spawned).toHaveLength(4);

    // Drain the two still-active runs so the test leaves no unfinished work.
    await transition(app, token, second.id, { to: "cancelled" });
    await transition(app, token, fourth.id, { to: "cancelled" });
    // Four worktrees and a queue under parallel files need more than the
    // default 30s before the wait itself becomes the failure.
  }, 60_000);

  it("starts queued work when the saved cap is raised", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const control = controlledRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: repo(),
      runtime: control.runtime,
      mergePollMs: 0,
    });

    const cards = ["One", "Two", "Three"].map((name) => ticket(db, name));
    for (const card of cards) {
      // oxlint-disable-next-line no-await-in-loop
      await confirm(app, token, card.id);
    }
    expect(control.spawned).toHaveLength(2);
    expect(db.getTicket(cards[2]!.id)?.state).toBe("queued");

    // The save itself asks the allocator for another pass; no unrelated event
    // is needed to start the card that was waiting on the old ceiling.
    expect((await put(app, "/api/settings", token, { maxAgents: 3 })).status).toBe(200);
    await waitFor(
      () => db.getTicket(cards[2]!.id)?.state === "in_progress",
      "the queued card to start after the cap rose",
    );
    expect(control.spawned).toHaveLength(3);

    for (const card of cards) {
      // oxlint-disable-next-line no-await-in-loop
      await transition(app, token, card.id, { to: "cancelled" });
    }
  });
});
