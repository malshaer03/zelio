import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { evidenceRevision } from "../src/run/evidence.js";
import { MAX_RESUMES, RunManager } from "../src/run/manager.js";
import { CodexRuntime } from "../src/run/codex-runtime.js";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import { RESUME_PROMPT } from "../src/run/prompt.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import type { Worktree } from "../src/run/worktree.js";

const made: string[] = [];

function tempDir(prefix = "zelio-resume-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function repo(): string {
  const dir = tempDir("zelio-resume-repo-");
  execFileSync("git", ["-C", dir, "init", "-q", "-b", "main"]);
  writeFileSync(join(dir, "README.md"), "a repo\n");
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=zelio",
      "-c",
      "user.email=zelio@example.invalid",
      "commit",
      "-qm",
      "init",
    ],
    { stdio: "ignore" },
  );
  return dir;
}

afterEach(() => {
  // A git process the run started can still be writing `.git` here; rmSync
  // retries ENOTEMPTY and EBUSY instead of failing the test that already passed.
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

interface Spawned {
  cwd: string;
  prompt: string;
  options: AgentSpawnOptions;
}

/**
 * A harness that records how it was started and then stays running: a resume
 * has to be observable at spawn time, before the first turn produces anything.
 */
function recordingRuntime(spawns: Spawned[]): AgentRuntime {
  return {
    spawn(cwd, prompt, options = {}) {
      spawns.push({ cwd, prompt, options });
      let finish!: () => void;
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const events = (async function* (): AsyncGenerator<AgentEvent> {
        yield {
          type: "tool_start",
          tool: "bash",
          args: { command: "pnpm check" },
          label: "Running pnpm check",
        };
        await done;
        yield { type: "settled" };
      })();
      return { aborted: false, abort: finish, events };
    },
  };
}

function manager(db: ZelioDb, runtime: AgentRuntime, root: string): RunManager {
  return new RunManager(
    db,
    runtime,
    () => {},
    "http://127.0.0.1:1",
    undefined,
    "gh",
    60_000,
    { maxAttempts: 2 },
    undefined,
    root,
  );
}

/** A card the restart found mid-run: in progress, with a process that is gone. */
function interrupted(source: string, session: { resumeCount?: number } = {}) {
  const db = new ZelioDb(":memory:");
  const ticket: Ticket = db.createTicket({
    title: "Add email digests",
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    state: "in_progress",
    profile: "developer",
  });
  const worktree: Worktree = { path: source, branch: `zelio/${ticket.id}`, created: false };
  return { db, ticket, worktree, session };
}

describe("a restart resumes the run it killed", () => {
  it("retains observed evidence on resume but rejects it when the worktree changes", async () => {
    const source = repo();
    const { db, ticket, worktree } = interrupted(source);
    const killed = db.startAgentRun(ticket.id, 1, null, { profile: "developer" });
    const revision = await evidenceRevision(source);
    expect(revision).not.toBeNull();
    const evidence = [{ id: "check", command: "pnpm check", outcome: "passed" as const, revision }];
    db.recordCommandEvidence(killed.id, evidence);
    const runs = manager(db, recordingRuntime([]), source);

    await runs.reconcileOrphans(async () => worktree);
    expect(db.latestAgentRun(ticket.id)?.command_evidence).toEqual(evidence);
    const report = {
      outcome: "ready_for_review" as const,
      summary: "Ready for review",
      required_evidence: [
        {
          requirement: "Checks pass",
          result: "met" as const,
          evidence: "Passed",
          command: "pnpm check",
        },
      ],
      remaining_assurance: [],
    };
    writeFileSync(join(source, "README.md"), "changed after the check\n");
    expect(await runs.reportResult(ticket.id, report)).toMatchObject({ ok: false });
    writeFileSync(join(source, "README.md"), "a repo\n");
    expect(await runs.reportResult(ticket.id, report)).toMatchObject({ ok: true });
    expect(db.getTicket(ticket.id)?.state).toBe("review");
    runs.cancel(ticket.id);
  });

  it("reopens the same conversation instead of briefing the ticket again", async () => {
    const source = repo();
    const { db, ticket, worktree } = interrupted(source);
    // The row a killed process leaves behind: still `running`, never finished.
    const killed = db.startAgentRun(ticket.id, 1, null, { profile: "developer" });
    expect(killed.session_id).toBe(killed.id);

    const spawns: Spawned[] = [];
    const runs = manager(db, recordingRuntime(spawns), source);

    const statuses = await runs.reconcileOrphans(async () => worktree);

    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.options.sessionId).toBe(killed.id);
    expect(spawns[0]?.options.sessionDir).toBe(join(source, ".zelio", "sessions"));
    // The continuation, not the brief: the conversation already has the brief.
    expect(spawns[0]?.prompt).toBe(RESUME_PROMPT);
    expect(spawns[0]?.prompt).not.toContain("Add email digests");

    // History says the killed run stalled; the new row is the same attempt,
    // continued, in the same session.
    expect(db.getAgentRun(killed.id)?.state).toBe("stalled");
    const resumed = db.latestAgentRun(ticket.id);
    expect(resumed).toMatchObject({
      attempt: 1,
      resume_count: 1,
      session_id: killed.id,
      profile: "developer",
      state: "running",
    });
    expect(resumed?.id).not.toBe(killed.id);
    expect(statuses[0]).toMatchObject({ attempt: 1, phase: "running" });

    runs.cancel(ticket.id);
  });

  it("resumes a developer mention with its original job, Codex session, and renewed token", async () => {
    const source = repo();
    const { db, ticket, worktree } = interrupted(source);
    const sessionId = "thr_existing";
    const harness = join(process.cwd(), "test/fixtures/fake-codex-app-server.mjs");
    const originalPrompt = `Ticket ${ticket.id}: ${ticket.title}\\nOriginal mention instruction`;
    db.startAgentRun(ticket.id, 2, null, {
      profile: "developer",
      harness,
      source: "comment",
      prompt: originalPrompt,
      systemPrompt: "COMMENT WRITER CONTRACT",
      id: sessionId,
    });

    const spawnOptions: AgentSpawnOptions[] = [];
    const codex = new CodexRuntime({ command: harness, timeoutMs: 5_000 });
    const runtime: AgentRuntime = {
      sessionIdFromHarness: () => true,
      spawn(cwd, prompt, options = {}) {
        spawnOptions.push(options);
        return codex.spawn(cwd, prompt, {
          ...options,
          env: { ...options.env, CODEX_FIXTURE_REQUIRE_RESUME: "1" },
        });
      },
    };
    const runs = manager(db, runtime, source);

    await runs.reconcileOrphans(async () => worktree);

    expect(spawnOptions).toHaveLength(1);
    expect(spawnOptions[0]?.sessionId).toBe(sessionId);
    expect(spawnOptions[0]?.command).toBe(harness);
    expect(spawnOptions[0]?.systemPrompt).toContain("COMMENT WRITER CONTRACT");
    expect(spawnOptions[0]?.env?.ZELIO_TICKET_TOKEN).toMatch(/^[a-f0-9]{48}$/);
    await vi.waitFor(
      () => {
        const currentRun = db.latestAgentRun(ticket.id);
        if (currentRun?.state === "running") throw new Error("resumed Codex turn is still running");
      },
      { timeout: 15_000, interval: 10 },
    );
    const current = db.latestAgentRun(ticket.id);
    expect(current).toMatchObject({
      job_source: "comment",
      harness,
      job_prompt: originalPrompt,
      session_id: sessionId,
      resume_count: 1,
    });
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.latestAgentRun(ticket.id)?.state).toBe("stalled");
  });

  it("reopens Pi's stored session for an interrupted developer mention", async () => {
    const source = repo();
    const { db, ticket, worktree } = interrupted(source);
    const harness = join(process.cwd(), "test/fixtures/fake-harness.mjs");
    const sessionId = "pi-session-to-resume";
    const originalPrompt = `Ticket ${ticket.id}: ${ticket.title}\\n@developer continue the original acceptance`;
    const systemPrompt = "COMMENT WRITER CONTRACT";
    db.startAgentRun(ticket.id, 2, null, {
      profile: "developer",
      harness,
      source: "comment",
      prompt: originalPrompt,
      systemPrompt,
      id: sessionId,
    });

    const spawns: Spawned[] = [];
    const pi = new PiRpcRuntime({ command: harness, timeoutMs: 5_000 });
    const runtime: AgentRuntime = {
      sessionIdFromHarness: () => false,
      spawn(cwd, prompt, options = {}) {
        spawns.push({ cwd, prompt, options });
        return pi.spawn(cwd, prompt, options);
      },
    };
    const runs = manager(db, runtime, source);
    await runs.reconcileOrphans(async () => worktree);
    await vi.waitFor(
      () => {
        const current = db.latestAgentRun(ticket.id);
        if (current?.state === "running") throw new Error("Pi's resumed turn is still running");
      },
      { timeout: 15_000, interval: 10 },
    );

    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.options.sessionId).toBe(sessionId);
    expect(spawns[0]?.options.command).toBe(harness);
    expect(spawns[0]?.options.systemPrompt).toContain(systemPrompt);
    expect(spawns[0]?.options.env?.ZELIO_TICKET_TOKEN).toMatch(/^[a-f0-9]{48}$/);
    expect(spawns[0]?.prompt).toBe(RESUME_PROMPT);
    expect(db.latestAgentRun(ticket.id)).toMatchObject({
      job_source: "comment",
      job_prompt: originalPrompt,
      job_system_prompt: systemPrompt,
      harness,
      session_id: sessionId,
      resume_count: 1,
      state: "stalled",
    });
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.getTicket(ticket.id)?.blocker_reason).toBeNull();
  });

  it("does not spend an attempt on the restart", async () => {
    const source = repo();
    const { db, ticket, worktree } = interrupted(source);
    db.startAgentRun(ticket.id, 1, null, { profile: "developer" });

    const first = manager(db, recordingRuntime([]), source);
    await first.reconcileOrphans(async () => worktree);

    // The resumed process is killed by a second restart before it says anything.
    const second = manager(db, recordingRuntime([]), source);
    await second.reconcileOrphans(async () => worktree);

    const latest = db.latestAgentRun(ticket.id);
    expect(latest).toMatchObject({ attempt: 1, resume_count: 2, state: "running" });
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");

    second.cancel(ticket.id);
  });

  it("hands the ticket to the person when the resume budget is spent", async () => {
    const source = repo();
    const { db, ticket, worktree } = interrupted(source);
    // The last attempt, already resumed as often as the board allows.
    db.startAgentRun(ticket.id, 2, null, { profile: "developer", resumeCount: MAX_RESUMES });

    const spawns: Spawned[] = [];
    const runs = manager(db, recordingRuntime(spawns), source);
    await runs.reconcileOrphans(async () => worktree);

    expect(spawns).toHaveLength(0);
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.getTicket(ticket.id)?.blocker_reason).toBeNull();
    expect(
      db
        .listComments(ticket.id)
        .some((comment) => comment.text.includes("Execution needs attention:")),
    ).toBe(true);
  });

  it("falls back to the next cold attempt when the row has no session", async () => {
    const source = tempDir("zelio-resume-legacy-");
    const file = join(source, "zelio.db");
    execFileSync("git", ["-C", source, "init", "-q", "-b", "main"]);
    writeFileSync(join(source, "README.md"), "a repo\n");
    execFileSync("git", ["-C", source, "add", "."]);
    execFileSync(
      "git",
      [
        "-C",
        source,
        "-c",
        "user.name=zelio",
        "-c",
        "user.email=zelio@example.invalid",
        "commit",
        "-qm",
        "init",
      ],
      { stdio: "ignore" },
    );

    const db = new ZelioDb(file);
    const ticket = db.createTicket({
      title: "Add email digests",
      goal: "One digest per thread per day",
      state: "in_progress",
      profile: "developer",
    });
    const killed = db.startAgentRun(ticket.id, 1, null, { profile: "developer" });
    db.close();

    // A row from before runs carried sessions.
    const raw = new DatabaseSync(file);
    raw.prepare("UPDATE agent_runs SET session_id = NULL WHERE id = ?").run(killed.id);
    raw.close();

    const reopened = new ZelioDb(file);
    const spawns: Spawned[] = [];
    const runs = manager(reopened, recordingRuntime(spawns), source);
    await runs.reconcileOrphans(async () => ({
      path: source,
      branch: `zelio/${ticket.id}`,
      created: false,
    }));

    expect(spawns).toHaveLength(1);
    // Nothing to resume, so the ticket gets a real next attempt with the brief.
    expect(spawns[0]?.options.sessionId).not.toBe(killed.id);
    expect(spawns[0]?.prompt).toContain("Add email digests");
    const retried = reopened.latestAgentRun(ticket.id);
    expect(retried).toMatchObject({ attempt: 2, resume_count: 0 });
    expect(retried?.session_id).toBe(retried?.id);

    runs.cancel(ticket.id);
    reopened.close();
  });
});
