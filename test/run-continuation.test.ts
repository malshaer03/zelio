import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { MAX_TURN_CONTINUATIONS } from "../src/run/manager.js";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import type { AgentEvent, AgentRun, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7489;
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

function setup(mode = "hold-continuation") {
  const root = mkdtempSync(join(tmpdir(), "zelio-run-continuation-"));
  made.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "a repository\n");
  git("add", "README.md");
  git("commit", "-qm", "init");
  const capture = join(root, "prompts.jsonl");
  const spawns: AgentSpawnOptions[] = [];
  const events: AgentEvent[] = [];
  const pi = new PiRpcRuntime({ command: fixture, timeoutMs: 15_000 });
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, options = {}) {
      spawns.push(options);
      const run = pi.spawn(cwd, prompt, {
        ...options,
        env: {
          ...options.env,
          PI_CONTINUATION_MODE: mode,
          PI_CONTINUATION_CAPTURE: capture,
        },
      });
      runs.push(run);
      return {
        get aborted() {
          return run.aborted;
        },
        abort: () => run.abort(),
        events: (async function* () {
          for await (const event of run.events) {
            events.push(event);
            yield event;
          }
        })(),
      };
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
  });
  const ticket = db.createTicket({
    title: "Complete the assigned ticket",
    goal: "Continue unfinished implementation in the same session",
    out_of_scope: "Changes to other tickets",
    acceptance: "Behavior works",
    likely_files: ["README.md"],
  });
  db.confirmTicket(ticket.id);
  db.transition(ticket.id, "queued", { profile: "developer" });
  return {
    app,
    db,
    ticket,
    spawns,
    events,
    post: (path: string, body: unknown, ticketToken?: string) =>
      app.request(`http://${HOST}${path}`, {
        method: "POST",
        headers: {
          host: HOST,
          origin: `http://${HOST}`,
          [ticketToken ? "x-zelio-ticket-token" : "x-zelio-token"]: ticketToken ?? token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    prompts: () =>
      readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as { message: string; pid: number; cwd: string; argv: string[] },
        ),
  };
}

async function waitFor(check: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 15_000, interval: 10 });
}

describe("continuing an idle developer through the board", () => {
  it.each(["ticket", "comment"])(
    "continues a %s run in the same session and still requires authenticated verification/status",
    async (source) => {
      const { db, ticket, post, spawns, events, prompts } = setup();
      if (source === "comment") {
        db.transition(ticket.id, "in_progress");
        db.transition(ticket.id, "blocked", {
          blocker_kind: "decision",
          blocker_reason: "prior run stopped",
        });
      }
      const started =
        source === "ticket"
          ? await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })
          : await post(`/api/tickets/${ticket.id}/comments`, {
              text: "@developer continue the original ticket",
            });
      expect(started.status).toBe(source === "ticket" ? 200 : 201);
      await waitFor(() =>
        events.some((event) => event.type === "text" && event.text === "continuation-ready"),
      );

      expect(spawns).toHaveLength(1);
      expect(db.latestAgentRun(ticket.id)?.state).toBe("running");
      expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
      const recorded = prompts();
      expect(recorded).toHaveLength(2);
      expect(recorded[1]?.message).toContain("Continue the original ticket");
      expect(recorded[1]?.message).toContain("do not restart inspection or repeat passing checks");
      expect(recorded[1]?.message).toContain("planner owns decomposition");
      expect(recorded[1]?.pid).toBe(recorded[0]?.pid);
      expect(recorded[1]?.cwd).toBe(recorded[0]?.cwd);
      expect(recorded[1]?.argv).toEqual(recorded[0]?.argv);
      expect(recorded[1]?.argv).toContain(db.latestAgentRun(ticket.id)?.session_id);
      // The first turn's verification command and the fixture's default check
      // both remain current-run evidence after continuation.
      expect(events.filter((event) => event.type === "tool_start")).toHaveLength(2);
      const ticketToken = spawns[0]?.env?.ZELIO_TICKET_TOKEN ?? "";
      expect(
        (await post(`/api/tickets/${ticket.id}/status`, { to: "review" }, ticketToken)).status,
      ).toBe(409);
      db.addComment({
        ticket_id: ticket.id,
        type: "done",
        author: "developer",
        text: "Implemented. Verification: pnpm check — passed; acceptance verified.",
      });
      expect(
        (
          await post(
            `/api/tickets/${ticket.id}/verification`,
            {
              command: "pnpm check",
              outcome: "passed",
              acceptance: "verified",
            },
            ticketToken,
          )
        ).status,
      ).toBe(200);
      expect(
        (await post(`/api/tickets/${ticket.id}/status`, { to: "review" }, ticketToken)).status,
      ).toBe(200);
      expect(await spawns[0]?.continuationPrompt?.()).toBeUndefined();
      await waitFor(() => db.latestAgentRun(ticket.id)?.state === "completed");
      expect(prompts()).toHaveLength(2);
      expect(db.getTicket(ticket.id)?.state).toBe("review");
      expect(db.latestAgentRun(ticket.id)?.input_tokens).toBe(20);
      expect(db.latestAgentRun(ticket.id)?.output_tokens).toBe(4);
    },
  );

  it("caps continuation and records an execution stall without suggesting a scope split", async () => {
    const { db, ticket, post, spawns, prompts } = setup("repeat");
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.latestAgentRun(ticket.id)?.state === "stalled");
    expect(spawns).toHaveLength(1);
    expect(prompts()).toHaveLength(1 + MAX_TURN_CONTINUATIONS);
    expect(new Set(prompts().map((prompt) => prompt.pid)).size).toBe(1);
    expect(db.latestAgentRun(ticket.id)?.state).toBe("stalled");
    expect(db.latestAgentRun(ticket.id)?.attempt).toBe(1);
    expect(db.latestAgentRun(ticket.id)?.input_tokens).toBe(10 * (1 + MAX_TURN_CONTINUATIONS));
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.getTicket(ticket.id)?.blocker_reason).toBeNull();
    expect(db.listComments(ticket.id).some((comment) => comment.type === "blocker")).toBe(false);
    const notice = db
      .listComments(ticket.id)
      .find((comment) => comment.text.startsWith("Execution needs attention:"));
    expect(notice?.text).toContain("without reporting a status");
    expect(notice?.text).toContain("continue its original acceptance criteria");
    expect(notice?.text).not.toMatch(/split|too large/);
  });

  it("stops continuation after a genuine authenticated Blocked report", async () => {
    const { db, ticket, post, spawns, events, prompts } = setup();
    await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" });
    await waitFor(() =>
      events.some((event) => event.type === "text" && event.text === "continuation-ready"),
    );
    const ticketToken = spawns[0]?.env?.ZELIO_TICKET_TOKEN ?? "";
    const report = await post(
      `/api/tickets/${ticket.id}/status`,
      {
        to: "blocked",
        reason: "External service credentials are unavailable",
        unblock: "Provide service credentials",
      },
      ticketToken,
    );
    expect(report.status).toBe(200);
    expect(await spawns[0]?.continuationPrompt?.()).toBeUndefined();
    await waitFor(() => db.latestAgentRun(ticket.id)?.state === "completed");
    expect(prompts()).toHaveLength(2);
    expect(db.getTicket(ticket.id)?.blocker_reason).toBe(
      "External service credentials are unavailable",
    );
  });

  it("does not continue a cancelled developer or a read-only reviewer", async () => {
    const cancelled = setup("hold-first");
    await cancelled.post(`/api/tickets/${cancelled.ticket.id}/transition`, { to: "in_progress" });
    await waitFor(() => cancelled.events.some((event) => event.type === "text"));
    const pendingContinuation = cancelled.spawns[0]?.continuationPrompt?.();
    expect(
      (await cancelled.post(`/api/tickets/${cancelled.ticket.id}/transition`, { to: "cancelled" }))
        .status,
    ).toBe(200);
    await expect(pendingContinuation).resolves.toBeUndefined();
    expect(await cancelled.spawns[0]?.continuationPrompt?.()).toBeUndefined();
    await waitFor(() => cancelled.db.latestAgentRun(cancelled.ticket.id)?.state === "cancelled");
    expect(cancelled.prompts()).toHaveLength(1);

    const reviewer = setup("repeat");
    reviewer.db.transition(reviewer.ticket.id, "in_progress");
    reviewer.db.transition(reviewer.ticket.id, "review");
    expect(
      (
        await reviewer.post(`/api/tickets/${reviewer.ticket.id}/comments`, {
          text: "@reviewer inspect this change",
        })
      ).status,
    ).toBe(201);
    await waitFor(() => reviewer.db.latestAgentRun(reviewer.ticket.id)?.state === "completed");
    expect(reviewer.spawns[0]?.continuationPrompt).toBeUndefined();
    expect(reviewer.prompts()).toHaveLength(1);
    expect(reviewer.db.getTicket(reviewer.ticket.id)?.state).toBe("review");
  });
});
