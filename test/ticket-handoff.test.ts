import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { canTransition } from "../src/db/lifecycle.js";
import { handoffBrief, handoffCommand, shellQuote } from "../src/run/handoff.js";
import type { AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7463;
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

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-handoff-repo-"));
  made.push(dir);
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { env: GIT_ENV });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

/** A run that stays alive until it is aborted, like a real harness mid-turn. */
function heldRuntime() {
  let aborted = false;
  let release: (() => void) | undefined;
  let spawns = 0;
  const runtime: AgentRuntime = {
    spawn(_cwd, _prompt, _options: AgentSpawnOptions = {}) {
      spawns += 1;
      return {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          release?.();
        },
        events: (async function* () {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          yield { type: "exit" as const, code: null, stderr: "", timedOut: false };
        })(),
      };
    },
  };
  return { runtime, aborted: () => aborted, spawns: () => spawns };
}

function request(
  app: ReturnType<typeof createApp>,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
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

/** Pulls the token back out of the pasted command, as the shell would. */
function tokenIn(command: string): string {
  return /ZELIO_TICKET_TOKEN='([0-9a-f]+)'/.exec(command)?.[1] ?? "";
}

describe("handing a ticket to the person's agent", () => {
  it("only lets a started ticket be handed off, and lets it come back", () => {
    expect(canTransition("in_progress", "handed_off")).toBe(true);
    expect(canTransition("review", "handed_off")).toBe(true);
    expect(canTransition("queued", "handed_off")).toBe(false);
    expect(canTransition("handed_off", "review")).toBe(true);
    expect(canTransition("handed_off", "in_progress")).toBe(true);
    expect(canTransition("handed_off", "done")).toBe(false);
  });

  it("builds a resume command that survives quotes in the brief", () => {
    const command = handoffCommand({
      harness: "claude",
      session: "sess-1",
      worktree: "/tmp/it's here",
      ticketId: "T-1",
      boardUrl: "http://127.0.0.1:7411",
      token: "abc",
      agentPath: "/opt/zelio/bin",
      brief: "don't stop",
    });
    expect(command).toBe(
      `cd '/tmp/it'\\''s here' && ZELIO_TICKET_ID='T-1' ZELIO_BOARD_URL='http://127.0.0.1:7411' ZELIO_TICKET_TOKEN='abc' PATH='/opt/zelio/bin':"$PATH" claude --resume 'sess-1' ${shellQuote("don't stop")}`,
    );
    expect(
      handoffCommand({
        harness: "codex",
        session: "th-9",
        worktree: "/w",
        ticketId: "T-1",
        boardUrl: "http://b",
        token: "t",
        brief: "b",
      }),
    ).toContain("codex resume 'th-9' 'b'");
    const brief = handoffBrief({ id: "T-1", title: "Digest", goal: "g", acceptance: "a" }, false);
    expect(brief).toContain("zelio ticket status T-1 --to review");
    expect(brief).toContain("Goal: g");
  });

  it("stops the board's run, never restarts it, and lets the resumed agent write to the card", async () => {
    const db = new ZelioDb(":memory:");
    const serverToken = generateToken();
    const held = heldRuntime();
    const app = createApp({
      db,
      token: serverToken,
      port: PORT,
      repoRoot: repo(),
      runtime: held.runtime,
      harness: "claude",
    });
    const person = { "x-zelio-token": serverToken };

    const ticket = queued(db);
    expect(
      (await request(app, `/api/tickets/${ticket.id}/transition`, person, { to: "in_progress" }))
        .status,
    ).toBe(200);
    const session = db.latestAgentRun(ticket.id)?.session_id;
    expect(session).toBeTruthy();

    const handed = await request(app, `/api/tickets/${ticket.id}/handoff`, person);
    expect(handed.status).toBe(200);
    const body = (await handed.json()) as { command: string; session: string; ticket: Ticket };
    expect(body.ticket.state).toBe("handed_off");
    expect(body.session).toBe(session);
    expect(body.command).toContain(`claude --resume '${session}'`);
    await vi.waitFor(() => expect(held.aborted()).toBe(true), { timeout: 15_000 });
    await vi.waitFor(() => expect(db.latestAgentRun(ticket.id)?.state).toBe("cancelled"), {
      timeout: 15_000,
    });
    expect(held.spawns()).toBe(1);
    // The token is never handed back on a read of the ticket.
    expect(JSON.stringify(db.getTicket(ticket.id))).not.toContain(tokenIn(body.command));

    const agent = { "x-zelio-ticket-token": tokenIn(body.command) };
    expect(
      (
        await request(
          app,
          `/api/tickets/${ticket.id}/agent-comments`,
          { "x-zelio-ticket-token": "nope" },
          {
            type: "comment",
            text: "hi",
          },
        )
      ).status,
    ).toBe(401);
    const progress = await request(app, `/api/tickets/${ticket.id}/agent-comments`, agent, {
      type: "comment",
      text: "Halfway there.",
    });
    expect(progress.status).toBe(201);
    expect(((await progress.json()) as { comment: { author: string } }).comment.author).toBe(
      "claude",
    );

    const early = await request(app, `/api/tickets/${ticket.id}/status`, agent, { to: "review" });
    expect(early.status).toBe(409);
    await request(app, `/api/tickets/${ticket.id}/agent-comments`, agent, {
      type: "done",
      text: "Digest added. Verification: pnpm test test/digest.test.ts",
    });
    const review = await request(app, `/api/tickets/${ticket.id}/status`, agent, { to: "review" });
    expect(review.status).toBe(200);
    expect(db.getTicket(ticket.id)?.state).toBe("review");

    // Leaving handed_off ends that agent's access.
    const late = await request(app, `/api/tickets/${ticket.id}/agent-comments`, agent, {
      type: "comment",
      text: "one more thing",
    });
    expect(late.status).toBe(401);
    expect(held.spawns()).toBe(1);
  });

  it("refuses a harness whose session cannot be resumed in a terminal", async () => {
    const db = new ZelioDb(":memory:");
    const serverToken = generateToken();
    const held = heldRuntime();
    const app = createApp({
      db,
      token: serverToken,
      port: PORT,
      repoRoot: repo(),
      runtime: held.runtime,
      harness: "pi",
    });
    const person = { "x-zelio-token": serverToken };
    const ticket = queued(db);
    await request(app, `/api/tickets/${ticket.id}/transition`, person, { to: "in_progress" });
    const handed = await request(app, `/api/tickets/${ticket.id}/handoff`, person);
    expect(handed.status).toBe(409);
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(held.aborted()).toBe(false);
  });
});
