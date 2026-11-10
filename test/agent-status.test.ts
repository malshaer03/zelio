import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { CODING_AGENT_PROMPT } from "../src/run/prompt.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7450;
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

function tempDir(prefix = "zelio-status-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repo(): string {
  const dir = tempDir("zelio-status-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function transition(
  app: ReturnType<typeof createApp>,
  ticketId: string,
  serverToken: string,
  body: unknown,
) {
  return app.request(`http://${HOST}/api/tickets/${ticketId}/transition`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": serverToken,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

/** The agent endpoint deliberately does not take the server token. */
function status(
  app: ReturnType<typeof createApp>,
  ticketId: string,
  ticketToken: string,
  body: unknown,
) {
  return app.request(`http://${HOST}/api/tickets/${ticketId}/status`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-ticket-token": ticketToken,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

/** The typed comment is the evidence the review gate reads. */
function verification(
  app: ReturnType<typeof createApp>,
  ticketId: string,
  ticketToken: string,
  body: unknown,
) {
  return app.request(`http://${HOST}/api/tickets/${ticketId}/verification`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-ticket-token": ticketToken,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function agentComment(
  app: ReturnType<typeof createApp>,
  ticketId: string,
  ticketToken: string,
  body: unknown,
) {
  return app.request(`http://${HOST}/api/tickets/${ticketId}/agent-comments`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-ticket-token": ticketToken,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function queued(db: ZelioDb, title = "Add email digests"): Ticket {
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

async function waitFor(check: () => boolean, label: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`${label} never happened`);
    },
    { timeout: 15_000, interval: 10 },
  );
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

function gatedEvents(setRelease: (release: () => void) => void): AsyncGenerator<AgentEvent> {
  return (async function* () {
    yield {
      type: "tool_start",
      tool: "edit",
      args: { path: "README.md" },
      label: "Editing README.md",
    };
    yield {
      type: "tool_start",
      tool: "bash",
      args: { command: "pnpm test test/digest.test.ts" },
      label: "Running pnpm test test/digest.test.ts",
    };
    yield { type: "tool_end", tool: "bash", isError: false };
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

  return {
    runtime,
    ready: () => typeof release === "function",
    aborted: () => aborted,
  };
}

async function startedTicket(db: ZelioDb, app: ReturnType<typeof createApp>, token: string) {
  const ticket = queued(db);
  const response = await transition(app, ticket.id, token, { to: "in_progress" });
  expect(response.status).toBe(200);
  return ticket;
}

describe("the agent status contract", () => {
  it("tells the agent how to report status without parsing its output", () => {
    expect(CODING_AGENT_PROMPT).toContain("Use report_result");
    expect(CODING_AGENT_PROMPT).toContain("Zelio handles scoped authentication");
    expect(CODING_AGENT_PROMPT).toContain("ready_for_review");
    expect(CODING_AGENT_PROMPT).toContain("Blocked requires a concrete obstacle");
    expect(CODING_AGENT_PROMPT).not.toContain("curl -");
    expect(CODING_AGENT_PROMPT).toContain(
      "The board does not infer status from your output, comments",
    );
  });

  it("gives the run a scoped token and moves its own ticket to review", async () => {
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
    db.addComment({
      ticket_id: ticket.id,
      type: "done",
      text: "An earlier attempt passed. Verification: pnpm test — passed.",
      author: "agent",
    });
    const started = await transition(app, ticket.id, serverToken, { to: "in_progress" });
    expect(started.status).toBe(200);
    await waitFor(() => Boolean(env.ZELIO_TICKET_TOKEN) && runtime.ready(), "the run env");

    expect(env.ZELIO_TICKET_ID).toBe(ticket.id);
    expect(env.ZELIO_STATUS_URL).toBe(`http://127.0.0.1:${PORT}/api/tickets/${ticket.id}/status`);
    expect(env.ZELIO_TICKET_TOKEN).toHaveLength(48);

    const denied = await status(app, ticket.id, "not-the-token", { to: "review" });
    expect(denied.status).toBe(401);

    // A review is a claim that the work was checked. A bare claim is refused.
    const noEvidence = await status(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      to: "review",
    });
    expect(noEvidence.status).toBe(409);
    expect(((await noEvidence.json()) as { error: string }).error).toContain("done comment");
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");

    const unobservedCommand = await verification(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      command: "pnpm check",
      outcome: "passed",
      acceptance: "verified",
    });
    expect(unobservedCommand.status).toBe(409);
    await verification(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      command: "pnpm test test/digest.test.ts",
      outcome: "passed",
      acceptance: "verified",
    });
    const staleDone = await status(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      to: "review",
    });
    expect(staleDone.status).toBe(409);
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");

    const doneComment = await agentComment(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      type: "done",
      text: "Digests implemented. Verification: pnpm test test/digest.test.ts — 3 passed. Publishing failed: push was rejected by the remote. Branch: fix/digests; commit: abc1234. Retry: retry the branch push and create the PR.",
    });
    expect(doneComment.status).toBe(201);

    const evidence = await verification(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      command: "pnpm test test/digest.test.ts",
      outcome: "passed",
      acceptance: "verified",
    });
    expect(evidence.status).toBe(200);
    const response = await status(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      to: "review",
    });
    expect(response.status).toBe(200);
    expect(db.getTicket(ticket.id)?.state).toBe("review");
    expect(db.getTicket(ticket.id)?.pr_url).toBeNull();
    expect(runtime.aborted()).toBe(true);

    const run = await waitForRun(db, ticket.id);
    expect(run.state).toBe("completed");
    expect(run.error).toBeNull();

    // A token belongs to the id it was minted for, not to the board.
    const other = queued(db, "Different ticket");
    db.transition(other.id, "in_progress");
    const wrongTicket = await status(app, other.id, env.ZELIO_TICKET_TOKEN ?? "", {
      to: "review",
    });
    expect(wrongTicket.status).toBe(401);
    expect(db.getTicket(other.id)?.state).toBe("in_progress");
  });

  it("records a blocker with its reason and stops the process", async () => {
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

    const ticket = await startedTicket(db, app, serverToken);
    await waitFor(() => Boolean(env.ZELIO_TICKET_TOKEN) && runtime.ready(), "the blocker env");

    const missingReason = await status(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      to: "blocked",
    });
    expect(missingReason.status).toBe(400);
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(runtime.aborted()).toBe(false);

    const response = await status(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      to: "blocked",
      reason: "The mailer has no local SMTP server",
      unblock: "Start a local SMTP server and retry",
    });
    expect(response.status).toBe(200);
    const blocked = db.getTicket(ticket.id);
    expect(blocked?.state).toBe("blocked");
    expect(blocked?.blocker_kind).toBe("decision");
    expect(blocked?.blocker_reason).toContain("no local SMTP server");
    expect(blocked?.blocker_unblock).toContain("Start a local SMTP server");
    expect(runtime.aborted()).toBe(true);
    expect((await waitForRun(db, ticket.id)).state).toBe("completed");
  });

  it("reports the live run count so the CLI can hold the Mac awake", async () => {
    const db = new ZelioDb(":memory:");
    const serverToken = generateToken();
    let env: Record<string, string> = {};
    const runtime = gatedRuntime((spawnEnv) => {
      env = spawnEnv;
    });
    const counts: number[] = [];
    const app = createApp({
      db,
      token: serverToken,
      port: PORT,
      repoRoot: repo(),
      runtime: runtime.runtime,
      onRunsChange: (running) => counts.push(running),
    });

    const ticket = await startedTicket(db, app, serverToken);
    await waitFor(() => Boolean(env.ZELIO_TICKET_TOKEN) && runtime.ready(), "the run env");
    await waitFor(() => counts.at(-1) === 1, "the live run count");
    expect(counts).toEqual([1]);

    // The assertion has to come off the moment nothing is running, or a board
    // left open overnight keeps a laptop out of sleep for no work at all.
    await agentComment(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      type: "done",
      text: "Digests implemented. Verification: pnpm test test/digest.test.ts — 3 passed.",
    });
    await verification(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", {
      command: "pnpm test test/digest.test.ts",
      outcome: "passed",
      acceptance: "verified",
    });
    await status(app, ticket.id, env.ZELIO_TICKET_TOKEN ?? "", { to: "review" });
    await waitForRun(db, ticket.id);
    await waitFor(() => counts.at(-1) === 0, "the idle report");
    expect(counts).toEqual([1, 0]);
  });
});
