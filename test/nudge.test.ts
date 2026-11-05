import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { watchPushNudges } from "../src/cloud/push-nudge.js";
import { ZelioDb } from "../src/db/db.js";
import type { AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const made: string[] = [];

async function* idleEvents() {
  yield { type: "settled" as const };
  yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
}

function idleRuntime(): AgentRuntime {
  return {
    spawn() {
      return { aborted: false, abort() {}, events: idleEvents() };
    },
  };
}

function gitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-nudge-"));
  made.push(dir);
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "zelio",
    GIT_AUTHOR_EMAIL: "zelio@example.invalid",
    GIT_COMMITTER_NAME: "zelio",
    GIT_COMMITTER_EMAIL: "zelio@example.invalid",
  };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

function post(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
      "x-zelio-token": token,
    },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the Mac's push nudge", () => {
  it("follows the board, not the route, and ignores refusals and snapshots", async () => {
    const repoRoot = gitRepo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    let nudges = 0;
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime: idleRuntime(),
    });
    // The process wires this once, after the relay exists. The app itself no
    // longer nudges, so a transition made anywhere on the board counts.
    watchPushNudges(db, () => (nudges += 1));

    const ticket = db.createTicket({
      title: "Move me",
      goal: "A card moves.",
      out_of_scope: "Push content.",
      acceptance: "One nudge.",
      likely_files: ["src/server/app.ts"],
    });
    db.confirmTicket(ticket.id);
    db.transition(ticket.id, "queued", { profile: "developer" });
    expect(nudges).toBe(0);

    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);
    expect(nudges).toBe(1);

    const snapshot = await app.request(`http://${HOST}/api/snapshot`, {
      headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
    });
    expect(snapshot.status).toBe(200);
    expect(nudges).toBe(1);

    const refused = await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "done" });
    expect(refused.status).toBe(409);
    expect(nudges).toBe(1);

    // A stalled run escalates directly through the database; no web route is
    // involved, and that is exactly the case the old call sites missed.
    db.transition(ticket.id, "blocked", {
      blocker_kind: "decision",
      blocker_reason: "the agent ended without reporting a status",
    });
    expect(nudges).toBe(2);
  });
});
