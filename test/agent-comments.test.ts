import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { CODING_AGENT_PROMPT } from "../src/run/prompt.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { ticketCommand } from "../src/ticket-cli.js";
import { CommentPreview } from "../src/web/components/ticket-panel.js";

const PORT = 7470;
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

function tempDir(prefix = "zelio-comments-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repo(): string {
  const dir = tempDir("zelio-comments-repo-");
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

function queued(db: ZelioDb): Ticket {
  const ticket = db.createTicket({
    title: "Add email digests",
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    likely_files: ["src/digest/"],
  });
  db.confirmTicket(ticket.id);
  return db.transition(ticket.id, "queued", { profile: "developer" });
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`${label} never happened`);
    },
    { timeout: 15_000, interval: 10 },
  );
}

function gatedEvents(setRelease: (release: () => void) => void): AsyncGenerator<AgentEvent> {
  return (async function* () {
    yield {
      type: "tool_start",
      tool: "edit",
      args: { path: "README.md" },
      label: "Editing README.md",
    };
    await new Promise<void>((resolve) => setRelease(resolve));
    yield { type: "exit", code: null, stderr: "", timedOut: false };
  })();
}

function gatedRuntime(onSpawn: (env: Record<string, string>) => void) {
  let release: (() => void) | undefined;
  let aborted = false;

  const runtime: AgentRuntime = {
    spawn(_cwd, _prompt, options: AgentSpawnOptions = {}) {
      onSpawn(options.env ?? {});
      return {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          release?.();
        },
        events: gatedEvents((resolve) => {
          release = resolve;
        }),
      };
    },
  };

  return { runtime, ready: () => typeof release === "function" };
}

describe("the coding agent's git contract", () => {
  it("allows commits and a pull request, but never a merge", () => {
    expect(CODING_AGENT_PROMPT).toContain("git commit");
    expect(CODING_AGENT_PROMPT).toContain("git push -u origin HEAD");
    expect(CODING_AGENT_PROMPT).toContain("gh pr create");
    expect(CODING_AGENT_PROMPT).toContain("Never merge it");
  });
});

describe("the agent comment CLI", () => {
  it("writes typed comments through the ticket token", async () => {
    const db = new ZelioDb(":memory:");
    const serverToken = generateToken();
    let env: Record<string, string> = {};
    const runtime = gatedRuntime((spawnEnv) => {
      env = spawnEnv;
    });
    const app = createApp({
      db,
      token: serverToken,
      port: PORT,
      repoRoot: repo(),
      runtime: runtime.runtime,
    });

    const ticket = queued(db);
    const request = db.addComment({
      ticket_id: ticket.id,
      type: "comment",
      author: "user",
      text: "Please check the queue",
    });
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, serverToken, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);
    await waitFor(() => Boolean(env.ZELIO_TICKET_TOKEN) && runtime.ready(), "the run env");

    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return app.request(url, init);
    }) as typeof fetch;

    const cliEnv = { ...process.env, ...env };
    try {
      expect(
        await ticketCommand(
          [
            "comment",
            ticket.id,
            "--type",
            "comment",
            "--reply-to",
            request.id,
            "--text",
            "I am checking the existing queue now.",
          ],
          cliEnv,
        ),
      ).toBe(0);
      expect(
        await ticketCommand(
          ["comment", ticket.id, "--type", "decision", "--text", "Used the existing mailer queue"],
          cliEnv,
        ),
      ).toBe(0);
      expect(
        await ticketCommand(
          [
            "comment",
            ticket.id,
            "--type",
            "blocker",
            "--blocker-kind",
            "needs_human",
            "--text",
            "The SMTP account is missing",
          ],
          cliEnv,
        ),
      ).toBe(0);

      const comments = db.listComments(ticket.id);
      expect(comments).toHaveLength(4);
      expect(comments[1]).toMatchObject({
        type: "comment",
        author: "developer",
        reply_to: request.id,
      });
      expect(comments[2]).toMatchObject({
        type: "decision",
        author: "developer",
        blocker_kind: null,
      });
      expect(comments[3]).toMatchObject({
        type: "blocker",
        author: "developer",
        blocker_kind: "needs_human",
      });
      expect(comments[3]!.text).toContain("SMTP account");

      // The CLI refuses another ticket before it even reaches the board.
      expect(
        await ticketCommand(
          ["comment", "T-someone-else", "--type", "done", "--text", "nope"],
          cliEnv,
        ),
      ).toBe(1);

      const wrongType = await ticketCommand(
        ["comment", ticket.id, "--type", "chat", "--text", "nope"],
        cliEnv,
      );
      expect(wrongType).toBe(1);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const wrongToken = await app.request(`http://${HOST}/api/tickets/${ticket.id}/agent-comments`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: ORIGIN,
        "x-zelio-ticket-token": "wrong",
        "content-type": "application/json",
      },
      body: JSON.stringify({ type: "done", text: "not mine" }),
    });
    expect(wrongToken.status).toBe(401);

    await post(app, `/api/tickets/${ticket.id}/transition`, serverToken, { to: "cancelled" });
  });
});

describe("the ticket timeline", () => {
  it("draws a blocker as a blocker, not as a decision", () => {
    const blocker = renderToStaticMarkup(
      createElement(CommentPreview, {
        comment: {
          id: "c1",
          ticket_id: "T-1",
          type: "blocker",
          text: "No SMTP server",
          author: "agent",
          blocker_kind: "needs_human",
          created_at: new Date().toISOString(),
        },
      }),
    );
    const decision = renderToStaticMarkup(
      createElement(CommentPreview, {
        comment: {
          id: "c2",
          ticket_id: "T-1",
          type: "decision",
          text: "Reuse the mailer queue",
          author: "agent",
          blocker_kind: null,
          created_at: new Date().toISOString(),
        },
      }),
    );

    expect(blocker).toContain("Blocker");
    expect(blocker).toContain("Needs you");
    expect(blocker).toContain("bg-danger-soft");
    expect(decision).toContain("Decision");
    expect(decision).toContain("bg-info-soft");
    expect(decision).not.toContain("Needs you");
  });
});

describe("an old comments table", () => {
  it("gets the blocker kind column without losing existing comments", () => {
    const file = join(tempDir(), "zelio.db");
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE comments (
        id TEXT PRIMARY KEY,
        ticket_id TEXT NOT NULL,
        type TEXT NOT NULL,
        text TEXT NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    old
      .prepare(
        "INSERT INTO comments (id, ticket_id, type, text, author, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run("c1", "T-old", "decision", "keep me", "orchestrator", new Date().toISOString());
    old.close();

    const db = new ZelioDb(file);
    expect(db.listComments("T-old")[0]?.blocker_kind).toBeNull();
    db.close();

    const reopened = new ZelioDb(file);
    expect(reopened.listComments("T-old")[0]?.text).toBe("keep me");
    reopened.close();
  });
});
