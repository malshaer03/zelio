import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { LeadConsultant, LeadDecision, LeadInput } from "../src/run/lead.js";
import { MAX_LEAD_CONSULTS, MAX_VERIFY_ROUNDS, repeatedVerifyFailure } from "../src/run/manager.js";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import type { AgentEvent, AgentRun, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7498;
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

type Write = { prompt: number; path: string; content?: string };
type Check = { label: string; command: string };

afterEach(() => {
  for (const run of runs.splice(0)) run.abort();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const stateCheck: Check = { label: "State file", command: "grep -qx ready state.txt" };
const draft: Write[] = [{ prompt: 1, path: "state.txt", content: "draft\n" }];
// The developer changes the work every round, so the same-check rule stays quiet
// and the rounds run out, which is the path these tests are about.
const churning: Write[] = [
  { prompt: 1, path: "state.txt", content: "draft\n" },
  { prompt: 2, path: "state.txt", content: "draft two\n" },
  { prompt: 3, path: "state.txt", content: "draft three\n" },
];

/**
 * `writesFor` takes the spawn's index, so the first attempt can write the broken
 * file and a restarted developer can write the fixed one. The lead is a fake that
 * answers from `decisions` in order and records what it was asked.
 */
function setup(options: {
  writesFor: (spawn: number) => Write[];
  verify: Check[];
  decisions?: (LeadDecision | null)[];
  mode?: string;
  selfVerifyFirst?: string;
  leadAttempt?: string;
  context?: string[];
}) {
  const root = mkdtempSync(join(tmpdir(), "zelio-run-lead-"));
  made.push(root);
  const inRoot = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  inRoot("init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "a repository\n");
  inRoot("add", "README.md");
  inRoot("commit", "-qm", "init");
  // A local bare remote so the ticket branch can be pushed for real.
  const originRoot = mkdtempSync(join(tmpdir(), "zelio-lead-origin-"));
  made.push(originRoot);
  const origin = join(originRoot, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  inRoot("remote", "add", "origin", origin);
  inRoot("push", "-q", "-u", "origin", "main");
  // A fake gh that always prints the pull request URL.
  const ghDir = mkdtempSync(join(tmpdir(), "zelio-lead-gh-"));
  made.push(ghDir);
  const gh = join(ghDir, "gh");
  writeFileSync(gh, "#!/bin/sh\necho https://github.com/o/r/pull/9\n");
  chmodSync(gh, 0o755);

  const capture = join(root, "prompts.jsonl");
  const spawns: AgentSpawnOptions[] = [];
  const handles: AgentRun[] = [];
  const events: AgentEvent[] = [];
  const pi = new PiRpcRuntime({ command: fixture, timeoutMs: 15_000 });
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, spawnOptions = {}) {
      spawns.push(spawnOptions);
      const writes = options.writesFor(spawns.length - 1);
      const run = pi.spawn(cwd, prompt, {
        ...spawnOptions,
        env: {
          ...spawnOptions.env,
          PI_CONTINUATION_MODE: options.mode ?? "repeat",
          PI_GATE_SELF_VERIFY: spawns.length === 1 ? (options.selfVerifyFirst ?? "pass") : "pass",
          PI_CONTINUATION_CAPTURE: capture,
          PI_GATE_WRITES: JSON.stringify(writes),
          PI_GATE_VERIFY_COMMAND: db.getTicket(ticket.id)?.verify[0]?.command ?? "pnpm check",
        },
      });
      runs.push(run);
      handles.push(run);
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

  const leadCalls: LeadInput[] = [];
  const decisions = [...(options.decisions ?? [])];
  const lead: LeadConsultant = async (input) => {
    leadCalls.push(input);
    if (options.leadAttempt) input.onAttempt?.(options.leadAttempt);
    return decisions.shift() ?? null;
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
    lead,
  });
  const ticket = db.createTicket({
    title: "Complete the assigned ticket",
    goal: "Write the state file the board checks",
    out_of_scope: "Changes to other tickets",
    acceptance: "The state file says ready",
    likely_files: ["state.txt"],
    ...(options.context ? { context: options.context } : {}),
    verify: options.verify,
  });
  db.confirmTicket(ticket.id);
  db.transition(ticket.id, "queued", { profile: "developer" });
  return {
    db,
    ticket,
    spawns,
    handles,
    events,
    leadCalls,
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
        .map((line) => JSON.parse(line) as { message: string; pid: number; cwd: string }),
  };
}

async function waitFor(check: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 15_000, interval: 10 });
}

describe("repeated Verify evidence", () => {
  it("requires two failed runs of the same check on known unchanged work", () => {
    const check = [{ label: "test", command: "pnpm test" }];
    const first = { id: "1", command: "pnpm test", outcome: "failed" as const, revision: "same" };
    const other = { id: "2", command: "pnpm check", outcome: "passed" as const, revision: "same" };
    const last = { ...first, id: "3" };
    expect(repeatedVerifyFailure(check, [first, other, last])).toEqual(last);
    expect(repeatedVerifyFailure(check, [first, { ...last, revision: "changed" }])).toBeUndefined();
    expect(repeatedVerifyFailure(check, [first, { ...last, revision: null }])).toBeUndefined();
    expect(repeatedVerifyFailure(check, [first, { ...last, outcome: "passed" }])).toBeUndefined();
  });
});

describe("the lead is consulted before a verified ticket is blocked", () => {
  it("applies guidance and restarts the developer with it", async () => {
    const { db, ticket, post, prompts, leadCalls } = setup({
      writesFor: (spawn) =>
        spawn === 0 ? churning : [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck],
      decisions: [{ decision: "guide", guidance: "Write the word ready into state.txt" }],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    expect(leadCalls).toHaveLength(1);
    expect(leadCalls[0]?.trigger).toBe("checks_failing");
    expect(leadCalls[0]?.failure).toContain('Check "State file" failed');
    expect(leadCalls[0]?.consult).toBe(1);
    expect(
      db
        .listComments(ticket.id)
        .some(
          (comment) => comment.author === "lead" && comment.text.includes("ready into state.txt"),
        ),
    ).toBe(true);
    const restarted = prompts().at(-1)?.message ?? "";
    expect(restarted).toContain("## Guidance from the lead");
    expect(restarted).toContain("Write the word ready into state.txt");
    expect(prompts()).toHaveLength(1 + MAX_VERIFY_ROUNDS + 1);
  }, 45_000);

  it("carries a handoff failure to the lead and restarts on its guidance without revising", async () => {
    const { db, ticket, post, prompts, leadCalls } = setup({
      writesFor: (spawn) =>
        spawn === 0 ? draft : [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck],
      selfVerifyFirst: "piped-fail",
      decisions: [{ decision: "guide", guidance: "Inspect the fixture and write ready." }],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");
    expect(leadCalls[0]?.failure).toContain("Tests  1 failed | 3 passed");
    expect(prompts().some((prompt) => prompt.message.includes("Do not simply rerun it"))).toBe(
      true,
    );
    expect(prompts().at(-1)?.message).toContain("Inspect the fixture and write ready.");
    expect(db.getTicket(ticket.id)?.verify).toEqual([stateCheck]);
  }, 45_000);

  it("includes the lead's unsuccessful attempt and captured failure in the blocker", async () => {
    const { db, ticket, post } = setup({
      writesFor: () => draft,
      verify: [stateCheck],
      selfVerifyFirst: "piped-fail",
      leadAttempt: "I inspected the fixture but could not decide.",
      decisions: [null],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "blocked");
    const blocker = db.listComments(ticket.id).find((comment) => comment.type === "blocker");
    expect(blocker?.text).toContain("Tests  1 failed | 3 passed");
    expect(blocker?.text).toContain("I inspected the fixture but could not decide.");
  }, 45_000);

  it("consults the lead after the second failure when the same check fails on unchanged work", async () => {
    const { db, ticket, post, prompts, leadCalls } = setup({
      // The first attempt writes the broken file and then changes nothing.
      writesFor: (spawn) =>
        spawn === 0 ? draft : [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck],
      decisions: [{ decision: "guide", guidance: "Write the word ready into state.txt" }],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    expect(leadCalls).toHaveLength(1);
    expect(leadCalls[0]?.trigger).toBe("checks_failing");
    expect(leadCalls[0]?.reason).toContain("did not change between the rounds");
    // The first attempt and its one fix round, then the lead; the restart is one prompt.
    expect(prompts()).toHaveLength(2 + 1);
  }, 45_000);

  it("asks the person one question when the lead needs a decision", async () => {
    const { db, ticket, post, leadCalls } = setup({
      writesFor: () => draft,
      verify: [stateCheck],
      decisions: [
        {
          decision: "ask",
          question: "Which file should hold the state?",
          options: ["state.txt", "STATE.md"],
        },
      ],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "blocked");

    const blocked = db.getTicket(ticket.id);
    expect(blocked?.blocker_kind).toBe("needs_human");
    expect(blocked?.blocker_reason).toBe("Which file should hold the state?");
    expect(blocked?.blocker_unblock).toContain("1) state.txt; 2) STATE.md");
    const question = db.listComments(ticket.id).find((comment) => comment.author === "lead");
    expect(question?.type).toBe("blocker");
    expect(question?.text).toContain("1) state.txt");
    expect(question?.text).toContain("2) STATE.md");
    expect(leadCalls).toHaveLength(1);
  }, 45_000);

  it("blocks with the original reason when the lead gives no usable answer", async () => {
    const { db, ticket, post, leadCalls } = setup({
      writesFor: () => churning,
      verify: [stateCheck],
      decisions: [null],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "blocked");

    const blocked = db.getTicket(ticket.id);
    expect(blocked?.blocker_reason).toContain(
      `Check "State file" still fails after ${MAX_VERIFY_ROUNDS} verification rounds`,
    );
    expect(
      db
        .listComments(ticket.id)
        .some(
          (comment) =>
            comment.type === "blocker" && comment.text.includes("The lead could not decide."),
        ),
    ).toBe(true);
    expect(leadCalls).toHaveLength(1);
  }, 45_000);

  it("applies a corrected verify list and restarts the developer on it", async () => {
    const { db, ticket, post, prompts, leadCalls } = setup({
      writesFor: () => [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [{ label: "State file", command: "grep -qx ready wrong.txt" }],
      decisions: [
        {
          decision: "revise",
          guidance: "The check looked at the wrong file.",
          verify: [stateCheck],
        },
      ],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    expect(db.getTicket(ticket.id)?.verify).toEqual([stateCheck]);
    expect(leadCalls).toHaveLength(1);
    const restarted = prompts().at(-1)?.message ?? "";
    expect(restarted).toContain("## Guidance from the lead");
    expect(restarted).toContain("The check looked at the wrong file.");
    expect(
      db
        .listComments(ticket.id)
        .some((comment) => comment.author === "lead" && comment.text.includes("Verify:")),
    ).toBe(true);
  }, 45_000);

  it("takes a blocked report on a verified ticket to the lead instead of blocking it", async () => {
    const { db, ticket, post, spawns, events, handles, leadCalls } = setup({
      mode: "hold-first",
      writesFor: () => [],
      verify: [stateCheck],
      decisions: [{ decision: "ask", question: "Which key should be used?", options: ["A", "B"] }],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => events.some((event) => event.type === "text"));

    const ticketToken = spawns[0]?.env?.ZELIO_TICKET_TOKEN ?? "";
    const response = await post(
      `/api/tickets/${ticket.id}/report`,
      {
        outcome: "blocked",
        summary: "Cannot continue",
        reason: "The API key is missing",
        unblock: "Provide the key",
        required_evidence: [],
        remaining_assurance: [],
      },
      ticketToken,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { state: string; escalated?: boolean };
    expect(body.state).toBe("blocked");
    expect(body.escalated).toBe(true);
    // The harness stops once its report is accepted; the test stands in for that stop.
    handles[0]?.abort();

    await waitFor(() => leadCalls.length === 1);
    expect(leadCalls[0]?.trigger).toBe("developer_blocked");
    expect(leadCalls[0]?.reason).toBe("The API key is missing");
    expect(leadCalls[0]?.failure).toBe("Provide the key");
    await waitFor(() => db.getTicket(ticket.id)?.state === "blocked");
    expect(db.getTicket(ticket.id)?.blocker_kind).toBe("needs_human");
  }, 45_000);

  it("gives the lead the planner's card facts and its own earlier answers", async () => {
    const { db, ticket, post, leadCalls } = setup({
      writesFor: (spawn) =>
        spawn === 0 ? churning : [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck],
      context: ["state.txt:1 — the board greps for the exact word ready", "User intent: ship it"],
      decisions: [{ decision: "guide", guidance: "The file needs the bare word ready" }],
    });
    db.addComment({
      ticket_id: ticket.id,
      type: "decision",
      author: "lead",
      text: "Lead guidance:\n\nWrite state.txt first",
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    expect(leadCalls).toHaveLength(1);
    expect(leadCalls[0]?.consult).toBe(2);
    expect(leadCalls[0]?.earlier).toEqual(["Lead guidance:\n\nWrite state.txt first"]);
    expect(leadCalls[0]?.likelyFiles).toEqual(["state.txt"]);
    expect(leadCalls[0]?.context).toEqual([
      "state.txt:1 — the board greps for the exact word ready",
      "User intent: ship it",
    ]);
  }, 45_000);

  it("stops consulting the lead at its limit and says so when it blocks", async () => {
    const { db, ticket, post, leadCalls } = setup({
      writesFor: () => draft,
      verify: [stateCheck],
      decisions: [{ decision: "guide", guidance: "Unused" }],
    });
    for (let index = 0; index < MAX_LEAD_CONSULTS; index += 1) {
      db.addComment({
        ticket_id: ticket.id,
        type: "decision",
        author: "lead",
        text: `earlier consult ${index}`,
      });
    }
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "blocked");

    expect(leadCalls).toHaveLength(0);
    expect(
      db
        .getTicket(ticket.id)
        ?.blocker_reason?.startsWith(
          `The lead already intervened ${MAX_LEAD_CONSULTS} times. Check "State file"`,
        ),
    ).toBe(true);
  }, 45_000);
});
