import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { ensureWorktree } from "../src/run/worktree.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7491;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "zelio-live-mentions-"));
  made.push(root);
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "ticket repository\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "initial commit");
  return root;
}

function ticket(db: ZelioDb) {
  const created = db.createTicket({
    title: "Answer a live question",
    goal: "Keep working after a person adds a note",
    out_of_scope: "Changing the ticket workflow",
    acceptance: "The active developer receives the note",
    likely_files: ["README.md"],
  });
  db.confirmTicket(created.id);
  return db.transition(created.id, "queued", { profile: "developer" });
}

function request(
  app: ReturnType<typeof createApp>,
  path: string,
  token: string,
  body: unknown,
  ticketToken?: string,
) {
  return app.request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
      ...(ticketToken ? { "x-zelio-ticket-token": ticketToken } : { "x-zelio-token": token }),
    },
    body: JSON.stringify(body),
  });
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`${label} never happened`);
    },
    { timeout: 15_000, interval: 10 },
  );
}

function harness() {
  let release: (() => void) | undefined;
  let aborted = false;
  let spawned = 0;
  let options: AgentSpawnOptions | undefined;
  const messages: string[] = [];
  let acknowledge: ((accepted: boolean) => void) | undefined;
  let acknowledgeWhen: (accepted: boolean) => void = (accepted) => acknowledge?.(accepted);
  let sendMessageCalled: (() => void) | undefined;
  const sendMessageReady = new Promise<void>((resolve) => {
    sendMessageCalled = resolve;
  });

  const runtime: AgentRuntime = {
    spawn(_cwd, _prompt, spawnOptions = {}) {
      spawned += 1;
      options = spawnOptions;
      return {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          release?.();
        },
        sendMessage(text) {
          messages.push(text);
          sendMessageCalled?.();
          return new Promise<boolean>((resolve) => {
            acknowledge = resolve;
            if (pendingAck !== undefined) resolve(pendingAck);
          });
        },
        events: (async function* (): AsyncGenerator<AgentEvent> {
          yield {
            type: "tool_start",
            tool: "read",
            args: { path: "README.md" },
            label: "Reading README.md",
          };
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          yield { type: "exit", code: null, stderr: "", timedOut: false };
        })(),
      };
    },
  };

  let pendingAck: boolean | undefined;
  return {
    runtime,
    messages,
    get spawned() {
      return spawned;
    },
    get aborted() {
      return aborted;
    },
    get options() {
      return options;
    },
    sendMessageReady,
    acknowledge(accepted: boolean) {
      pendingAck = accepted;
      acknowledgeWhen(accepted);
    },
    release() {
      release?.();
    },
  };
}

describe("live agent mentions", () => {
  it("delivers a comment to the current developer run and records its threaded reply", async () => {
    const root = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const agent = harness();
    const app = createApp({ db, token, port: PORT, repoRoot: root, runtime: agent.runtime });
    const card = ticket(db);

    try {
      const start = await request(app, `/api/tickets/${card.id}/transition`, token, {
        to: "in_progress",
      });
      expect(start.status).toBe(200);
      await waitFor(() => Boolean(agent.options?.env?.ZELIO_TICKET_TOKEN), "live developer run");
      await ensureWorktree(root, card.id);
      const initialRun = db.latestAgentRun(card.id);
      expect(initialRun).toMatchObject({ state: "running", profile: "developer" });

      const mentionRequest = request(app, `/api/tickets/${card.id}/comments`, token, {
        text: "@developer can you check whether the current helper handles empty input?",
      });
      await agent.sendMessageReady;
      expect(agent.spawned).toBe(1);
      expect(agent.aborted).toBe(false);
      expect(agent.messages).toHaveLength(1);
      const comment = db.listComments(card.id).find((entry) => entry.author === "user")!;

      expect(agent.messages[0]).toContain(`--reply-to "${comment.id}"`);
      agent.acknowledge(true);
      const posted = await mentionRequest;
      expect(posted.status).toBe(201);
      expect(db.getTicket(card.id)?.state).toBe("in_progress");
      expect(db.listComments(card.id).at(-1)?.text).toContain("Mention delivered");
      expect(db.latestAgentRun(card.id)?.id).toBe(initialRun?.id);

      const reply = await request(
        app,
        `/api/tickets/${card.id}/agent-comments`,
        token,
        {
          type: "comment",
          text: "The helper returns early for empty input.",
          reply_to: comment.id,
        },
        agent.options?.env?.ZELIO_TICKET_TOKEN,
      );
      expect(reply.status).toBe(201);
      const { comment: agentComment } = (await reply.json()) as {
        comment: { author: string; profile?: string; run_id: string; reply_to: string };
      };
      expect(agentComment).toMatchObject({
        author: "developer",
        run_id: initialRun?.id,
        reply_to: comment.id,
      });
      expect(db.getTicket(card.id)?.state).toBe("in_progress");
      expect(agent.spawned).toBe(1);
      expect(agent.aborted).toBe(false);
    } finally {
      await request(app, `/api/tickets/${card.id}/transition`, token, { to: "cancelled" });
      await waitFor(() => db.latestAgentRun(card.id)?.state !== "running", "run cancellation");
      db.close();
      for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("saves a wrong-profile mention without claiming delivery or starting another run", async () => {
    const root = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const agent = harness();
    const app = createApp({ db, token, port: PORT, repoRoot: root, runtime: agent.runtime });
    const card = ticket(db);

    try {
      await request(app, `/api/tickets/${card.id}/transition`, token, { to: "in_progress" });
      await waitFor(() => Boolean(agent.options?.env?.ZELIO_TICKET_TOKEN), "live developer run");

      const response = await request(app, `/api/tickets/${card.id}/comments`, token, {
        text: "@reviewer please inspect the current diff",
      });

      expect(response.status).toBe(201);
      expect(agent.messages).toEqual([]);
      expect(agent.spawned).toBe(1);
      expect(agent.aborted).toBe(false);
      expect(db.getTicket(card.id)?.state).toBe("in_progress");
      expect(db.listComments(card.id).at(-1)?.text).toContain(
        "cannot receive messages during this run",
      );
    } finally {
      await request(app, `/api/tickets/${card.id}/transition`, token, { to: "cancelled" });
      await waitFor(() => db.latestAgentRun(card.id)?.state !== "running", "run cancellation");
      db.close();
      for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not leave a running record when a steer acknowledgement arrives after the run ends", async () => {
    const root = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const agent = harness();
    const app = createApp({ db, token, port: PORT, repoRoot: root, runtime: agent.runtime });
    const card = ticket(db);

    try {
      await request(app, `/api/tickets/${card.id}/transition`, token, { to: "in_progress" });
      await waitFor(() => Boolean(agent.options?.env?.ZELIO_TICKET_TOKEN), "live developer run");
      const mentionRequest = request(app, `/api/tickets/${card.id}/comments`, token, {
        text: "@developer please handle empty input too",
      });
      await agent.sendMessageReady;
      await request(app, `/api/tickets/${card.id}/transition`, token, { to: "review" });
      await waitFor(() => db.latestAgentRun(card.id)?.state !== "running", "run completion");
      agent.acknowledge(true);
      expect((await mentionRequest).status).toBe(201);
      await waitFor(() => db.latestAgentRun(card.id)?.state !== "running", "terminal run record");
      expect(db.latestAgentRun(card.id)?.state).not.toBe("running");
      expect(db.getTicket(card.id)?.state).toBe("review");
      const snapshot = await app.request(`${ORIGIN}/api/snapshot`, {
        headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
      });
      const body = (await snapshot.json()) as {
        runStatuses: { ticketId: string; phase: string }[];
      };
      expect(
        body.runStatuses.filter(
          (status) => status.ticketId === card.id && status.phase === "running",
        ),
      ).toEqual([]);
      expect(agent.spawned).toBe(1);
    } finally {
      agent.release();
      await waitFor(() => db.latestAgentRun(card.id)?.state !== "running", "run completion");
      db.close();
      for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
    }
  });
});
