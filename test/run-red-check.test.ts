import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { RED_CHECK_PROMPT, RED_CHECK_STILL_PASSES } from "../src/run/manager.js";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import type { AgentRun, AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7484;
const HOST = `127.0.0.1:${PORT}`;
const fixture = join(process.cwd(), "test/fixtures/continuation-harness.mjs");
const made: string[] = [];
const runs: AgentRun[] = [];
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

afterEach(() => {
  for (const run of runs.splice(0)) run.abort();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * The board with the red check on and no automatic review: a real harness
 * process in a real worktree, whose writes on each prompt are given by `writes`.
 */
function setup(
  writes: { prompt: number; path: string; content: string }[],
  verify: { label: string; command: string }[],
) {
  const root = mkdtempSync(join(tmpdir(), "zelio-red-run-"));
  made.push(root);
  const inRoot = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  inRoot("init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "a repository\n");
  inRoot("add", "README.md");
  inRoot("commit", "-qm", "init");
  const originRoot = mkdtempSync(join(tmpdir(), "zelio-red-run-origin-"));
  made.push(originRoot);
  const origin = join(originRoot, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  inRoot("remote", "add", "origin", origin);
  inRoot("push", "-q", "-u", "origin", "main");
  const ghDir = mkdtempSync(join(tmpdir(), "zelio-red-run-gh-"));
  made.push(ghDir);
  const gh = join(ghDir, "gh");
  writeFileSync(gh, "#!/bin/sh\necho https://github.com/o/r/pull/9\n");
  chmodSync(gh, 0o755);

  const capture = join(root, "prompts.jsonl");
  const pi = new PiRpcRuntime({ command: fixture, timeoutMs: 15_000 });
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, spawnOptions = {}) {
      const run = pi.spawn(cwd, prompt, {
        ...spawnOptions,
        env: {
          ...spawnOptions.env,
          PI_CONTINUATION_MODE: "repeat",
          PI_CONTINUATION_CAPTURE: capture,
          PI_GATE_WRITES: JSON.stringify(writes),
          PI_GATE_VERIFY_COMMAND: verify[0]?.command ?? "pnpm check",
        },
      });
      runs.push(run);
      return run;
    },
  };

  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    runtime,
    retryPolicy: { maxAttempts: 1 },
    mergePollMs: 0,
    ghCommand: gh,
    testsFirstEnabled: false,
    redCheckEnabled: true,
  });
  const ticket = db.createTicket({
    title: "Write the state file",
    goal: "The state file says ready",
    out_of_scope: "Changes to other tickets",
    acceptance: "The state file says ready",
    likely_files: ["state.txt"],
    context: [],
    verify,
  });
  db.confirmTicket(ticket.id);
  db.transition(ticket.id, "queued", { profile: "developer" });

  const start = () =>
    app.request(`http://${HOST}/api/tickets/${ticket.id}/transition`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: `http://${HOST}`,
        "x-zelio-token": token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ to: "in_progress" }),
    });
  const prompts = () =>
    readFileSync(capture, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { message: string });
  return { db, ticket, start, prompts };
}

async function waitFor(check: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 15_000, interval: 10 });
}

describe("the red check stands between passing checks and Review", () => {
  it("sends the run back once when its checks also pass on the old code, then goes on with a note", async () => {
    const writes = [
      { prompt: 1, path: "state.txt", content: "one\n" },
      { prompt: 2, path: "state.txt", content: "two\n" },
      { prompt: 3, path: "state.txt", content: "three\n" },
      { prompt: 4, path: "state.txt", content: "four\n" },
    ];
    const { db, ticket, start, prompts } = setup(writes, [
      { label: "Readme exists", command: "test -f README.md" },
    ]);
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    // One send-back with the reason, then Review: a refactor's tests are meant
    // to pass both ways, so the board notes it instead of blocking.
    expect(prompts()[1]?.message).toContain(RED_CHECK_PROMPT);
    expect(prompts()).toHaveLength(2);
    expect(
      db
        .listComments(ticket.id)
        .filter((comment) => comment.author === "zelio")
        .map((comment) => comment.text),
    ).toContain(RED_CHECK_STILL_PASSES);
  }, 45_000);

  it("publishes when the checks fail on the old code", async () => {
    const { db, ticket, start, prompts } = setup(
      [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      [{ label: "State ready", command: "grep -qx ready state.txt" }],
    );
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    expect(prompts()).toHaveLength(1);
  }, 45_000);
});
