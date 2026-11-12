import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { IDLE_RUN_PROMPT } from "../src/run/manager.js";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import type { AgentRun, AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7482;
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

type Write = { prompt: number; path: string; content: string };

/**
 * The board as a person runs it: a real harness process per run, in a real
 * worktree, whose writes on each prompt come from `writesFor(spawn)`.
 */
function setup(writesFor: (spawn: number) => Write[]) {
  const root = mkdtempSync(join(tmpdir(), "zelio-idle-"));
  made.push(root);
  const inRoot = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  inRoot("init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "a repository\n");
  inRoot("add", "README.md");
  inRoot("commit", "-qm", "init");
  const originRoot = mkdtempSync(join(tmpdir(), "zelio-idle-origin-"));
  made.push(originRoot);
  const origin = join(originRoot, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  inRoot("remote", "add", "origin", origin);
  inRoot("push", "-q", "-u", "origin", "main");
  const ghDir = mkdtempSync(join(tmpdir(), "zelio-idle-gh-"));
  made.push(ghDir);
  const gh = join(ghDir, "gh");
  writeFileSync(gh, "#!/bin/sh\necho https://github.com/o/r/pull/9\n");
  chmodSync(gh, 0o755);

  const capture = join(root, "prompts.jsonl");
  const pi = new PiRpcRuntime({ command: fixture, timeoutMs: 15_000 });
  let spawns = 0;
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, spawnOptions = {}) {
      const writes = writesFor(spawns);
      spawns += 1;
      const run = pi.spawn(cwd, prompt, {
        ...spawnOptions,
        env: {
          ...spawnOptions.env,
          PI_CONTINUATION_MODE: "repeat",
          PI_CONTINUATION_CAPTURE: capture,
          PI_GATE_WRITES: JSON.stringify(writes),
          PI_GATE_VERIFY_COMMAND: "grep -qx ready state.txt",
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
  });
  const ticket = db.createTicket({
    title: "Write the state file",
    goal: "Today: no state file. After: it says ready. Done when: state.txt reads ready.",
    out_of_scope: "Changes to other tickets",
    acceptance: "The state file says ready",
    likely_files: ["state.txt"],
    verify: [{ label: "State ready", command: "grep -qx ready state.txt" }],
  });
  db.confirmTicket(ticket.id);
  db.transition(ticket.id, "queued", { profile: "developer" });

  const post = (path: string, body: unknown) =>
    app.request(`http://${HOST}${path}`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: `http://${HOST}`,
        "x-zelio-token": token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const prompts = () =>
    readFileSync(capture, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { message: string; pid: number });
  const trail = () =>
    `state ${db.getTicket(ticket.id)?.state}; spawns ${spawns}; comments: ${db
      .listComments(ticket.id)
      .map(
        (comment) =>
          `[${comment.author}/${comment.type}] ${comment.text.replace(/\s+/g, " ").slice(0, 160)}`,
      )
      .join(" | ")}`;
  return { db, ticket, post, prompts, spawned: () => spawns, trail };
}

async function waitFor(check: () => boolean, what: () => string): Promise<void> {
  await vi.waitFor(() => expect(check(), what()).toBe(true), { timeout: 15_000, interval: 10 });
}

describe("a run that changes nothing is not done because earlier work passes", () => {
  it("sends a follow-up run that edited nothing back once, then lets it finish", async () => {
    // The first run does the work; the person's follow-up run only reads, the
    // case where a run said "I'm replacing the pickers" and changed nothing.
    const { db, ticket, post, prompts, spawned, trail } = setup((spawn) =>
      spawn === 0 ? [{ prompt: 1, path: "state.txt", content: "ready\n" }] : [],
    );
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    // Review lands before the process settles; a mention sent to a live run
    // is delivered to it instead of starting the follow-up run.
    await waitFor(
      () =>
        db.getTicket(ticket.id)?.state === "review" &&
        db.latestAgentRun(ticket.id)?.state !== "running",
      trail,
    );
    const firstRun = prompts();
    // The first run made a change, so the guard stayed quiet.
    expect(firstRun.map((prompt) => prompt.message).join("\n")).not.toContain(IDLE_RUN_PROMPT);

    expect(
      (
        await post(`/api/tickets/${ticket.id}/comments`, {
          text: "@developer please put the word in capitals",
        })
      ).status,
    ).toBe(201);
    await waitFor(() => spawned() === 2, trail);
    await waitFor(
      () =>
        db.getTicket(ticket.id)?.state === "review" &&
        db.latestAgentRun(ticket.id)?.state !== "running",
      trail,
    );

    const followUp = prompts().slice(firstRun.length);
    const idle = followUp.filter((prompt) => prompt.message.includes(IDLE_RUN_PROMPT));
    expect(idle).toHaveLength(1);
    // Once: the second time it goes on, because a question needs no edit.
    expect(followUp).toHaveLength(2);
  }, 45_000);
});
