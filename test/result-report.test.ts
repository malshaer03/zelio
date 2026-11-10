import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { evidenceRevision } from "../src/run/evidence.js";
import { normaliseRunResult, resultComment, type RunResult } from "../src/run/result.js";
import registerResultTool from "../src/run/result-tool.js";
import type { AgentEvent, AgentRun, AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { ticketCommand } from "../src/ticket-cli.js";
import {
  CODING_AGENT_PROMPT,
  COMMENT_AGENT_PROMPT,
  RESUME_PROMPT,
  RESULT_REPORTING_INSTRUCTIONS,
} from "../src/run/prompt.js";

const HOST = "127.0.0.1:7494";
const made: string[] = [];
const running: AgentRun[] = [];
const settled: Array<() => boolean> = [];
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { env: gitEnv, encoding: "utf8" });
function temp() {
  const path = mkdtempSync(join(tmpdir(), "zelio-result-"));
  made.push(path);
  return path;
}
function repo() {
  const path = temp();
  git(path, "init", "-q", "-b", "main");
  writeFileSync(join(path, "contract.sol"), "contract Escrow {}\n");
  git(path, "add", "contract.sol");
  git(path, "commit", "-qm", "seed");
  return path;
}
const report = (): RunResult => ({
  outcome: "ready_for_review",
  summary: "Implemented the escrow change; ready for review, not deployment.",
  required_evidence: [
    {
      requirement: "Agreed balance-conservation fuzz checks",
      result: "met",
      evidence: "Observed 100000 passing fuzz cases",
      command: "forge test --fuzz-runs 100000",
      limitations: "Fuzzing does not prove all economic or oracle properties",
    },
  ],
  remaining_assurance: [
    {
      requirement: "Previously agreed independent security audit",
      owner: "human auditor",
      next_step: "Audit the change before any deployment decision",
    },
  ],
});
function queued(db: ZelioDb) {
  const ticket = db.createTicket({
    title: "Update escrow",
    goal: "Preserve balances",
    out_of_scope: "Deployment",
    acceptance: "Balance-conservation checks pass; independent audit belongs to later human review",
    likely_files: ["contract.sol"],
  });
  db.confirmTicket(ticket.id);
  return db.transition(ticket.id, "queued", { profile: "developer" });
}
afterEach(async () => {
  for (const run of running.splice(0)) run.abort();
  await vi.waitFor(() => expect(settled.every((check) => check())).toBe(true), {
    timeout: 15_000,
    interval: 10,
  });
  settled.splice(0);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});
async function waitFor(check: () => boolean) {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 15_000, interval: 10 });
}

async function setup(parallelFinish = false) {
  const root = repo();
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const ticket = queued(db);
  let env: Record<string, string> = {};
  let worktree = "";
  let ready = false;
  let aborted = false;
  let parallelFinished = false;
  let release!: () => void;
  let releaseReporter!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reporterGate = new Promise<void>((resolve) => {
    releaseReporter = resolve;
  });
  const runtime: AgentRuntime = {
    spawn(cwd, _prompt, options = {}) {
      worktree = cwd;
      env = options.env ?? {};
      const run: AgentRun = {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          release();
          releaseReporter();
        },
        events: (async function* (): AsyncGenerator<AgentEvent> {
          // Concurrent calls must not exchange their outputs or successful state.
          yield {
            type: "tool_start",
            tool: "bash",
            callId: "fuzz",
            args: { command: "forge test --fuzz-runs 100000" },
            label: "Fuzzing",
          };
          yield {
            type: "tool_start",
            tool: "bash",
            callId: "other",
            args: { command: "slither ." },
            label: "Analysis",
          };
          yield { type: "tool_output", tool: "bash", callId: "other", text: "analysis failed" };
          yield { type: "tool_end", tool: "bash", callId: "other", isError: true };
          yield { type: "tool_output", tool: "bash", callId: "fuzz", text: "100000 passed" };
          yield { type: "tool_end", tool: "bash", callId: "fuzz", isError: false };
          // Successful evidence survives the bounded UI trace being rotated out.
          for (let index = 0; index < 14; index += 1) {
            yield {
              type: "tool_start",
              tool: "read",
              callId: `read-${index}`,
              args: { path: "contract.sol" },
              label: "Reading",
            };
            yield { type: "tool_end", tool: "read", callId: `read-${index}`, isError: false };
          }
          if (parallelFinish) {
            yield {
              type: "tool_start",
              tool: "read",
              callId: "parallel",
              args: {},
              label: "Reading",
            };
          }
          yield {
            type: "tool_start",
            tool: "report_result",
            callId: "report",
            args: {},
            label: "Reporting",
          };
          ready = true;
          await gate;
          if (parallelFinish) {
            yield { type: "tool_end", tool: "read", callId: "parallel", isError: false };
            parallelFinished = true;
            await reporterGate;
          }
          yield { type: "tool_end", tool: "report_result", callId: "report", isError: false };
          yield { type: "exit", code: aborted ? 143 : 0, stderr: "", timedOut: false };
        })(),
      };
      running.push(run);
      return run;
    },
  };
  const app = createApp({
    db,
    token,
    port: 7494,
    repoRoot: root,
    runtime,
    mergePollMs: 0,
    retryPolicy: { maxAttempts: 1 },
  });
  const started = await app.request(`http://${HOST}/api/tickets/${ticket.id}/transition`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: `http://${HOST}`,
      "x-zelio-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify({ to: "in_progress" }),
  });
  expect(started.status).toBe(200);
  settled.push(() => db.latestAgentRun(ticket.id)?.state !== "running");
  await waitFor(() => ready);
  const post = (
    body: unknown,
    id = ticket.id,
    key = env.ZELIO_TICKET_TOKEN ?? "",
    path = "report",
  ) =>
    app.request(`http://${HOST}/api/tickets/${id}/${path}`, {
      method: "POST",
      headers: { host: HOST, "x-zelio-ticket-token": key, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    app,
    db,
    ticket,
    env,
    worktree,
    post,
    release,
    releaseReporter,
    parallelFinished: () => parallelFinished,
    aborted: () => aborted,
  };
}

describe("agreed verification and assurance", () => {
  it("keeps limitations and later owners without claiming universal proof or deployment approval", () => {
    expect(normaliseRunResult(report())).toEqual({ ok: true, report: report() });
    const text = resultComment(report());
    expect(text).toContain("does not prove all economic");
    expect(text).toContain("owner: human auditor");
    expect(text).toContain("Remaining assurance (not completed)");
    expect(text).toContain("not a guarantee of correctness/security or authorization to deploy");
  });
  it.each(["failed", "unverified"])("refuses Review when a required proof is %s", (result) => {
    const value = report();
    value.required_evidence[0]!.result = result as "failed" | "unverified";
    expect(normaliseRunResult(value)).toMatchObject({ ok: false });
  });
  it("does not let a required proof also be deferred to another owner", () => {
    const value = report();
    value.remaining_assurance[0]!.requirement = value.required_evidence[0]!.requirement;
    expect(normaliseRunResult(value)).toMatchObject({
      ok: false,
      error: expect.stringContaining("cannot also be deferred"),
    });
  });
  it("requires concrete blocker information and bounded reports", () => {
    expect(
      normaliseRunResult({ outcome: "blocked", summary: "Missing service access" }),
    ).toMatchObject({ ok: false });
    expect(
      normaliseRunResult({
        outcome: "blocked",
        summary: "Missing service access",
        reason: "Audit service credentials unavailable",
        unblock: "Provide audit service access",
      }),
    ).toMatchObject({ ok: true });
    expect(normaliseRunResult({ ...report(), summary: "x".repeat(33_000) })).toMatchObject({
      ok: false,
    });
    expect(normaliseRunResult({ ...report(), outcome: "done" })).toMatchObject({ ok: false });
  });
  it("uses the same reporting contract on initial, comment, and resumed developer paths", () => {
    for (const prompt of [CODING_AGENT_PROMPT, COMMENT_AGENT_PROMPT, RESUME_PROMPT]) {
      expect(prompt).toContain(RESULT_REPORTING_INSTRUCTIONS);
      expect(prompt).not.toContain("curl -");
      expect(prompt).toContain("A required proof cannot be silently replaced with tests");
      expect(prompt).toContain("no progress/keepalive status update is needed");
    }
  });
  it("identifies worktree content independently of commits and catches edited or untracked inputs", async () => {
    const root = repo();
    const before = await evidenceRevision(root);
    expect(before).not.toBeNull();
    git(root, "commit", "--allow-empty", "-qm", "metadata only");
    expect(await evidenceRevision(root)).toBe(before);
    writeFileSync(join(root, "contract.sol"), "contract Escrow { uint balance; }\n");
    const changed = await evidenceRevision(root);
    expect(changed).not.toBe(before);
    git(root, "add", "contract.sol");
    git(root, "commit", "-qm", "update contract");
    expect(await evidenceRevision(root)).toBe(changed);
    writeFileSync(join(root, "new.sol"), "contract Added {}\n");
    expect(await evidenceRevision(root)).not.toBe(changed);
  });
});

describe("controller-owned result delivery", () => {
  it("does not abort the reporter when an unrelated parallel tool finishes", async () => {
    const context = await setup(true);
    expect((await context.post(report())).status).toBe(200);
    context.release();
    await waitFor(context.parallelFinished);
    expect(context.aborted()).toBe(false);
    context.releaseReporter();
    await waitFor(() => context.db.latestAgentRun(context.ticket.id)?.state === "completed");
    expect(context.aborted()).toBe(true);
  });

  it("accepts a native report atomically, preserves assurance, and acknowledges before stopping", async () => {
    const context = await setup();
    const { app, db, ticket, env, post, release } = context;
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
      app.request(String(url), init),
    );
    let tool: Parameters<Parameters<typeof registerResultTool>[0]["registerTool"]>[0] | undefined;
    registerResultTool({
      registerTool(value) {
        tool = value;
      },
    });
    expect(tool?.name).toBe("report_result");
    expect(tool?.executionMode).toBe("sequential");
    const receipt = await tool!.execute("report", report());
    expect(receipt.details).toEqual({ accepted: true, state: "review" });
    expect(context.aborted()).toBe(false);
    expect(db.getTicket(ticket.id)?.state).toBe("review");
    expect(db.latestAgentRun(ticket.id)?.result_report).toEqual(report());
    expect(db.latestAgentRun(ticket.id)?.command_evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "fuzz",
          command: "forge test --fuzz-runs 100000",
          outcome: "passed",
        }),
        expect.objectContaining({
          id: "other",
          command: "slither .",
          outcome: "failed",
          revision: null,
        }),
      ]),
    );
    expect((await post(report())).status).toBe(200); // Same receipt, not duplicate comments.
    expect((await post({ ...report(), summary: "different report" })).status).toBe(409);
    const done = db.listComments(ticket.id).filter((comment) => comment.type === "done");
    expect(done).toHaveLength(1);
    expect(done[0]?.run_id).toBe(db.latestAgentRun(ticket.id)?.id);
    expect(done[0]?.text).toContain("owner: human auditor");
    release();
    await waitFor(() => db.latestAgentRun(ticket.id)?.state === "completed");
    expect(context.aborted()).toBe(true);
    expect(db.latestAgentRun(ticket.id)?.error).toBeNull();
  });
  it("does not mistake failed, unobserved, or stale command evidence for a passed requirement", async () => {
    const context = await setup();
    const { db, ticket, post, worktree } = context;
    for (const command of ["slither .", "forge test", "pnpm check"]) {
      const value = report();
      value.required_evidence[0]!.command = command;
      expect((await post(value)).status).toBe(409);
    }
    writeFileSync(join(worktree, "contract.sol"), "contract Escrow { uint changed; }\n");
    expect((await post(report())).status).toBe(409);
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.latestAgentRun(ticket.id)?.result_report).toBeNull();
    expect(db.listComments(ticket.id).filter((comment) => comment.type === "done")).toHaveLength(0);
  });
  it("keeps malformed reports recoverable and rejects another ticket or invalid token", async () => {
    const { db, ticket, post } = await setup();
    expect((await post(report(), ticket.id, "wrong-token")).status).toBe(401);
    const other = queued(db);
    expect((await post(report(), other.id)).status).toBe(401);
    expect((await post({ ...report(), outcome: "in_progress" })).status).toBe(400);
    const value = report();
    value.required_evidence[0]!.result = "unverified";
    expect((await post(value)).status).toBe(400);
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect((await post(report())).status).toBe(200);
  });
  it("explains invalid legacy progress requests without changing state", async () => {
    const { ticket, db, post } = await setup();
    const response = await post({ to: "in_progress" }, ticket.id, undefined, "status");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "invalid_status_target",
      allowed: ["review", "blocked"],
      current_state: "in_progress",
      error: expect.stringContaining("no progress/keepalive update is needed"),
    });
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
  });
  it("supports CLI reporting without exposing URL/token mechanics to the agent", async () => {
    const context = await setup();
    const { app, env, db, ticket, release } = context;
    vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
      app.request(String(url), init),
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const file = join(temp(), "result.json");
    writeFileSync(file, JSON.stringify(report()));
    expect(await ticketCommand(["report", "T-other", "--file", file], env)).toBe(1);
    expect(await ticketCommand(["report", ticket.id, "--file", file], env)).toBe(0);
    expect(db.getTicket(ticket.id)?.state).toBe("review");
    release();
    await waitFor(() => db.latestAgentRun(ticket.id)?.state === "completed");
  });
  it("records a genuine external blocker with its exact unblock condition", async () => {
    const { db, ticket, post, release } = await setup();
    const blocked = {
      outcome: "blocked",
      summary: "Required proof cannot run",
      reason: "Formal-verification service access is unavailable",
      unblock: "Provide the approved verification service credentials",
    };
    expect((await post(blocked)).status).toBe(200);
    expect(db.getTicket(ticket.id)).toMatchObject({
      state: "blocked",
      blocker_reason: blocked.reason,
      blocker_unblock: blocked.unblock,
    });
    expect(db.latestAgentRun(ticket.id)?.result_report?.outcome).toBe("blocked");
    release();
    await waitFor(() => db.latestAgentRun(ticket.id)?.state === "completed");
  });
  it("persists accepted evidence/assurance across reopen without rerunning analysis or commands", () => {
    const file = join(temp(), "board.db");
    const db = new ZelioDb(file);
    const ticket = queued(db);
    db.transition(ticket.id, "in_progress");
    const run = db.startAgentRun(ticket.id);
    db.recordAgentResult(run.id, report(), resultComment(report()));
    db.close();
    const reopened = new ZelioDb(file);
    expect(reopened.getAgentRun(run.id)?.result_report).toEqual(report());
    expect(reopened.getTicket(ticket.id)?.state).toBe("review");
    expect(reopened.listComments(ticket.id)).toHaveLength(1);
    reopened.close();
  });
});
