import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { LeadConsultant, LeadInput } from "../src/run/lead.js";
import type { AgentEvent, AgentRuntime } from "../src/run/types.js";
import { STEER_HEADING, type WatchdogDecision, type WatchdogInput } from "../src/run/watchdog.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7467;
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
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "zelio-run-watchdog-"));
  made.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: GIT_ENV, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "ticket repository\n");
  git("add", ".");
  git("commit", "-qm", "initial commit");
  return root;
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`${label} never happened`);
    },
    { timeout: 15_000, interval: 10 },
  );
}

/**
 * A developer that reads the same file three times and then keeps working
 * until it is stopped. It accepts every steering message. Reads are recorded
 * without hashing the worktree, so the loop is in the history long before the
 * backstop's first look.
 */
function looping(failedVerify = false) {
  let release: (() => void) | undefined;
  let aborted = false;
  const messages: string[] = [];
  const runtime: AgentRuntime = {
    spawn() {
      return {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          release?.();
        },
        async sendMessage(text) {
          messages.push(text);
          return true;
        },
        events: (async function* (): AsyncGenerator<AgentEvent> {
          if (failedVerify) {
            for (let index = 0; index < 2; index += 1) {
              const callId = `verify-${index}`;
              yield {
                type: "tool_start",
                tool: "bash",
                args: { command: "true" },
                label: "Running Verify",
                callId,
              };
              yield {
                type: "tool_output",
                tool: "bash",
                text: `failure ${index}: missing repo fixture`,
                callId,
              };
              yield { type: "tool_end", tool: "bash", isError: true, callId };
            }
          }
          for (let index = 0; index < (failedVerify ? 0 : 3); index += 1) {
            const callId = `call-${index}`;
            yield {
              type: "tool_start",
              tool: "read",
              args: { path: "README.md" },
              label: "Reading README.md",
              callId,
            };
            yield { type: "tool_end", tool: "read", isError: false, callId };
          }
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          yield { type: "exit", code: null, stderr: "", timedOut: false };
        })(),
      };
    },
  };
  return {
    runtime,
    messages,
    get aborted() {
      return aborted;
    },
  };
}

/** The fake watchdog answers from what it was shown, so a look's timing cannot change the test. */
function setup(answer: (input: WatchdogInput) => WatchdogDecision, failedVerify = false) {
  const root = repo();
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const agent = looping(failedVerify);
  const looks: WatchdogInput[] = [];
  const leadCalls: LeadInput[] = [];
  const lead: LeadConsultant = async (input) => {
    leadCalls.push(input);
    return null;
  };
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    runtime: agent.runtime,
    retryPolicy: { maxAttempts: 1 },
    mergePollMs: 0,
    testsFirstEnabled: false,
    lead,
    watchdog: async (input) => {
      looks.push(input);
      return answer(input);
    },
    watchdogTickMs: 40,
    watchdogBackstopMs: 1_500,
  });
  const created = db.createTicket({
    title: "Make the test pass",
    goal: "Fix the case in a.test.ts",
    out_of_scope: "Other tests",
    acceptance: "test/a.test.ts passes",
    likely_files: ["src/a.ts"],
    verify: [{ label: "unit", command: "true" }],
  });
  db.confirmTicket(created.id);
  const card = db.transition(created.id, "queued", { profile: "developer" });
  const start = () =>
    app.request(`${ORIGIN}/api/tickets/${card.id}/transition`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: ORIGIN,
        "content-type": "application/json",
        "x-zelio-token": token,
      },
      body: JSON.stringify({ to: "in_progress" }),
    });
  cleanups.push(async () => {
    await app.request(`${ORIGIN}/api/tickets/${card.id}/transition`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: ORIGIN,
        "content-type": "application/json",
        "x-zelio-token": token,
      },
      body: JSON.stringify({ to: "cancelled" }),
    });
    await waitFor(() => db.latestAgentRun(card.id)?.state !== "running", "run end");
    db.close();
  });
  /** The live run trace the board shows, read the way the board reads it. */
  const trace = async (): Promise<{ tool: string | null; label: string }[]> => {
    const response = await app.request(`${ORIGIN}/api/snapshot`, {
      headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
    });
    const body = (await response.json()) as {
      runStatuses: { ticketId: string; actions?: { tool: string | null; label: string }[] }[];
    };
    return body.runStatuses.find((status) => status.ticketId === card.id)?.actions ?? [];
  };
  return { db, agent, looks, leadCalls, card, start, trace };
}

const STEER = "Stop rereading README.md; edit src/a.ts.";
const ESCALATE = "The ticket's verify command does not test a.test.ts.";
const sawLoop = (input: WatchdogInput) =>
  input.reasons.some((reason) => reason.startsWith("read "));

const watchdogComments = (db: ZelioDb, ticketId: string) =>
  db.listComments(ticketId).filter((comment) => comment.author === "watchdog");

describe("the run watchdog", () => {
  it("steers a looping developer run mid-work and leaves it running", async () => {
    const { db, agent, looks, card, start, trace } = setup((input) =>
      sawLoop(input) ? { decision: "steer", message: STEER } : { decision: "continue" },
    );
    expect((await start()).status).toBe(200);

    await waitFor(() => agent.messages.length === 1, "the steer");
    const loop = looks.find(sawLoop)!;
    expect(loop.reasons).toEqual(["read README.md three times without changing it"]);
    expect(loop.calls).toHaveLength(3);
    expect(agent.messages[0]).toContain(STEER);
    expect(agent.aborted).toBe(false);
    await waitFor(() => watchdogComments(db, card.id).length === 1, "the steer comment");
    const [comment] = watchdogComments(db, card.id);
    expect(comment).toMatchObject({ type: "system" });
    expect(comment!.text).toMatch(new RegExp(`^${STEER_HEADING} 1 of 3:`));
    expect(db.latestAgentRun(card.id)?.state).toBe("running");
    // The look shows in the run's own trace, with what it answered.
    await vi.waitFor(
      async () =>
        expect(await trace()).toContainEqual(
          expect.objectContaining({
            tool: "watchdog",
            label: "Watchdog: steered (read README.md three times without changing it)",
          }),
        ),
      { timeout: 15_000, interval: 20 },
    );

    // The backstop keeps looking after the cooldown, and a later look sees the
    // steer that was sent; the loop it answered is not raised again.
    await waitFor(() => looks.some((look) => look.earlierSteers.length === 1), "a later look");
    const later = looks.find((look) => look.earlierSteers.length === 1)!;
    expect(later.reasons).toEqual(["routine look: nothing has looked at this run for a while"]);
    expect(agent.messages).toHaveLength(1);
  });

  it("steers repeated failed Verify and sends its evidence to the lead on escalation", async () => {
    const { db, agent, looks, leadCalls, card, start } = setup(
      (input) =>
        input.earlierSteers.length
          ? { decision: "escalate", reason: "Still stuck after investigation" }
          : {
              decision: "steer",
              message: "Inspect the failing test and fixture before rerunning.",
            },
      true,
    );
    expect((await start()).status).toBe(200);
    await waitFor(() => leadCalls.length === 1, "the lead consult");
    expect(looks[0]?.reasons.join(" ")).toContain("failed twice on unchanged work");
    expect(agent.messages[0]).toContain("Inspect the failing test and fixture before rerunning");
    expect(leadCalls[0]?.failure).toContain("failure 1: missing repo fixture");
    expect(leadCalls[0]?.actions.join("\n")).toContain("worktree unchanged since previous command");
    expect(leadCalls[0]?.watchdog?.[0]).toContain("Inspect the failing test");
    await waitFor(() => db.getTicket(card.id)?.state === "blocked", "the block");
    expect(
      db
        .listComments(card.id)
        .some(
          (comment) => comment.type === "blocker" && comment.text.includes("missing repo fixture"),
        ),
    ).toBe(true);
  });

  it("stops the run for the lead, which sees the watchdog's steers", async () => {
    const { db, agent, leadCalls, card, start } = setup((input) =>
      input.earlierSteers.length > 0
        ? { decision: "escalate", reason: ESCALATE }
        : sawLoop(input)
          ? { decision: "steer", message: STEER }
          : { decision: "continue" },
    );
    expect((await start()).status).toBe(200);

    await waitFor(() => leadCalls.length === 1, "the lead consult");
    expect(agent.aborted).toBe(true);
    expect(leadCalls[0]).toMatchObject({ trigger: "drifting", reason: ESCALATE });
    expect(leadCalls[0]!.watchdog).toHaveLength(1);
    expect(leadCalls[0]!.watchdog![0]).toContain(STEER);
    expect(watchdogComments(db, card.id).map((comment) => comment.text)).toContain(
      `The watchdog stopped this run for the lead: ${ESCALATE}`,
    );
    // The run ends with one comment that says every time the watchdog looked.
    await waitFor(
      () => watchdogComments(db, card.id).some((c) => c.text.startsWith("Watchdog looked")),
      "the summary",
    );
    const summary = watchdogComments(db, card.id).find((c) =>
      c.text.startsWith("Watchdog looked"),
    )!;
    expect(summary.text).toContain(
      "in: steered. Why it looked: read README.md three times without changing it",
    );
    expect(summary.text).toContain("in: stopped for the lead. Why it looked: routine look");
    // A lead with no answer blocks the ticket, as it does for any other trigger.
    await waitFor(() => db.getTicket(card.id)?.state !== "in_progress", "the block");
  });
});
