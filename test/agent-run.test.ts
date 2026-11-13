import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { MAX_RESUMES } from "../src/run/manager.js";
import { PiRpcRuntime, readUsage, runToolLabel } from "../src/run/pi-rpc.js";
import { CODING_AGENT_PROMPT, RESUME_PROMPT, REVIEW_AGENT_PROMPT } from "../src/run/prompt.js";
import { ensureWorktree } from "../src/run/worktree.js";
import type {
  AgentEvent,
  AgentRun,
  AgentRuntime,
  AgentSpawnOptions,
  RunStatus,
} from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { readRunStatus } from "../src/web/lib/api.js";
import { RunActivity } from "../src/web/components/run-activity.js";
import { TicketCard } from "../src/web/components/ticket-card.js";

const PORT = 7440;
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

function tempDir(prefix = "zelio-run-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repo(): string {
  const dir = tempDir("zelio-run-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function post(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function* editingEvents(cwd: string): AsyncGenerator<AgentEvent> {
  yield {
    type: "tool_start",
    tool: "edit",
    args: { path: "README.md" },
    label: "Editing README.md",
  };
  writeFileSync(join(cwd, "README.md"), "changed by the ticket\n");
  git(cwd, "add", "README.md");
  git(cwd, "commit", "-qm", "feat: update the readme");
  git(cwd, "push", "-q", "-u", "origin", "HEAD");
  yield { type: "settled" };
  yield { type: "exit", code: 0, stderr: "", timedOut: false };
}

function gatedEvents(
  first: AgentEvent,
  last: AgentEvent,
  setRelease: (release: () => void) => void,
  completedCommand?: string,
): AsyncGenerator<AgentEvent> {
  return (async function* () {
    yield first;
    if (completedCommand) {
      yield {
        type: "tool_start",
        tool: "bash",
        args: { command: completedCommand },
        label: `Running ${completedCommand}`,
      };
      yield { type: "tool_end", tool: "bash", isError: false };
    }
    await new Promise<void>((resolve) => setRelease(resolve));
    yield last;
  })();
}

/**
 * Starts a command, waits for the board to attach, prints one long line, then
 * holds the run open until the test is done reading the stream.
 */
async function* streamingEvents(
  onGate: (release: () => void) => void,
  onHold: (resume: () => void) => void,
): AsyncGenerator<AgentEvent> {
  yield {
    type: "tool_start",
    tool: "bash",
    args: { command: "cd /repo/.zelio/worktrees/T-1 && pnpm test" },
    label: "Running pnpm test",
  };
  await new Promise<void>((resolve) => onGate(resolve));
  yield {
    // A long single line must keep its end, like a real terminal.
    type: "tool_output",
    tool: "bash",
    text: `${"x".repeat(600)}PASS src/top-bar.test.tsx\n`,
  };
  await new Promise<void>((resolve) => onHold(resolve));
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

async function waitFor(check: () => boolean, label: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`${label} never happened`);
    },
    { timeout: 15_000, interval: 10 },
  );
}

/** A run that ends cleanly and never reports a status — the stall, in one line. */
async function* silentEvents(): AsyncGenerator<AgentEvent> {
  yield { type: "exit", code: 0, stderr: "", timedOut: false };
}

describe("run labels", () => {
  it("shows the command, not the worktree path it starts with", () => {
    const label = runToolLabel("bash", {
      command:
        "cd /Users/someone/Desktop/apps/side-hustles/zelio/.zelio/worktrees/T-ed1ee811 && pnpm exec vitest run test/top-bar.test.tsx",
    });

    expect(label.startsWith("Running ")).toBe(true);
    expect(label).not.toContain(".zelio/worktrees");
    expect(label).toContain("pnpm exec vitest run");
  });

  it("leaves a command that does not cd alone", () => {
    expect(runToolLabel("bash", { command: "git status --short" })).toBe(
      "Running git status --short",
    );
  });
});

describe("the pi runtime", () => {
  it("turns the RPC stream into text, tool and lifecycle events", async () => {
    const dir = tempDir();
    const harness = join(dir, "harness.mjs");
    writeFileSync(
      harness,
      `#!/usr/bin/env node
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const result = (text) => ({ content: [{ type: "text", text }], details: {} });
process.stdin.once("data", () => {
  emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "working" } });
  emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "README.md" } });
  emit({ type: "tool_execution_end", toolCallId: "c1", toolName: "read", result: result("file body"), isError: false });
  // bash reports its whole output so far; only the new part should be forwarded.
  emit({ type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: { command: "cd /repo/.zelio/worktrees/T-1 && pnpm test" } });
  emit({ type: "tool_execution_update", toolCallId: "c2", toolName: "bash", partialResult: result("line one\\n") });
  emit({ type: "tool_execution_update", toolCallId: "c2", toolName: "bash", partialResult: result("line one\\nline two\\n") });
  emit({ type: "tool_execution_end", toolCallId: "c2", toolName: "bash", result: result("line one\\nline two\\ndone\\n"), isError: false });
  emit({ type: "agent_settled" });
});
process.stdin.on("end", () => process.exit(0));
setTimeout(() => process.exit(0), 5000);
`,
    );
    chmodSync(harness, 0o755);

    const run = new PiRpcRuntime({ command: harness, timeoutMs: 20_000 }).spawn(
      dir,
      "do the ticket",
    );
    const events: AgentEvent[] = [];
    for await (const event of run.events) events.push(event);

    expect(events).toEqual([
      { type: "text", text: "working" },
      {
        type: "tool_start",
        tool: "read",
        args: { path: "README.md" },
        label: "Reading README.md",
        callId: "c1",
      },
      { type: "tool_output", tool: "read", text: "file body", callId: "c1" },
      { type: "tool_end", tool: "read", isError: false, callId: "c1" },
      {
        type: "tool_start",
        tool: "bash",
        args: { command: "cd /repo/.zelio/worktrees/T-1 && pnpm test" },
        label: "Running pnpm test",
        callId: "c2",
      },
      { type: "tool_output", tool: "bash", text: "line one\n", callId: "c2" },
      { type: "tool_output", tool: "bash", text: "line two\n", callId: "c2" },
      { type: "tool_output", tool: "bash", text: "done\n", callId: "c2" },
      { type: "tool_end", tool: "bash", isError: false, callId: "c2" },
      { type: "settled" },
      { type: "exit", code: 0, stderr: "", timedOut: false },
    ]);
  });
});

function usageHarness(
  dir: string,
  records: { input: number; output: number; cost?: number }[],
): string {
  const harness = join(dir, "usage-harness.mjs");
  writeFileSync(
    harness,
    `#!/usr/bin/env node
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
process.stdin.once("data", () => {
${records
  .map((record) => {
    const usage = `input: ${record.input}, output: ${record.output}${
      record.cost === undefined ? "" : `, cost: ${record.cost}`
    }`;
    return `  emit({ type: "message_end", message: { usage: { ${usage} } } });`;
  })
  .join("\n")}
  emit({ type: "agent_settled" });
});
process.stdin.on("end", () => process.exit(0));
setTimeout(() => process.exit(0), 5000);
`,
  );
  chmodSync(harness, 0o755);
  return harness;
}

describe("the model a run used", () => {
  it("stores the resolved model on its row and leaves it null when none resolved", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({ title: "Record the model" });
    const modelled = db.startAgentRun(ticket.id, 1, null, {
      harness: "codex",
      model: "gpt-6-astra",
    });
    const unmodelled = db.startAgentRun(ticket.id, 2, null, { harness: "pi", model: null });
    const legacy = db.startAgentRun(ticket.id, 3, null, { harness: "pi" });

    expect(db.getAgentRun(modelled.id)?.model).toBe("gpt-6-astra");
    expect(db.getAgentRun(unmodelled.id)?.model).toBeNull();
    expect(db.getAgentRun(legacy.id)?.model).toBeNull();
  });
});

describe("what a run cost", () => {
  it("sums the input and output tokens the end-of-message records carry", async () => {
    const repoRoot = repo();
    const harness = usageHarness(tempDir(), [
      { input: 120, output: 30 },
      { input: 80, output: 20 },
    ]);
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime: new PiRpcRuntime({ command: harness, timeoutMs: 20_000 }),
      retryPolicy: { breakerStalls: 1 },
    });

    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);

    const record = await waitForRun(db, ticket.id);
    expect(record.input_tokens).toBe(200);
    expect(record.output_tokens).toBe(50);
    // The ticket detail reads the latest stored row, tokens included.
    const detail = await app.request(`http://${HOST}/api/tickets/${ticket.id}`, {
      headers: { host: HOST, "x-zelio-token": token },
    });
    const body = (await detail.json()) as {
      run: { input_tokens: number | null; output_tokens: number | null };
    };
    expect(body.run.input_tokens).toBe(200);
    expect(body.run.output_tokens).toBe(50);
    expect(db.tokenTotals()).toEqual({ input: 200, output: 50, total: 250 });
  });

  it("leaves both columns null when the harness reports no usage", async () => {
    const repoRoot = repo();
    const harness = usageHarness(tempDir(), []);
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime: new PiRpcRuntime({ command: harness, timeoutMs: 20_000 }),
    });

    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });

    const record = await waitForRun(db, ticket.id);
    // Silence is not zero: no usage was reported, so the row has no number.
    expect(record.input_tokens).toBeNull();
    expect(record.output_tokens).toBeNull();
  });

  it("counts cached prompt tokens as input, not just fresh input", () => {
    // A cache-heavy provider reports most of the prompt as cacheRead. Reading
    // only `input` made a long run look almost free.
    expect(
      readUsage({ input: 100, output: 5, cacheRead: 500, cacheWrite: 20, totalTokens: 625 }),
    ).toEqual({ input: 620, output: 5, cost: null });
    expect(readUsage({ input_tokens: 7, output_tokens: 3 })).toEqual({
      input: 7,
      output: 3,
      cost: null,
    });
    expect(readUsage({})).toBeNull();
  });

  it("reads the cost pi reports on message.usage, flat or nested, or null when missing", () => {
    // A priced message keeps its dollars; a message that only counted tokens
    // must not read as a free run.
    expect(readUsage({ input: 100, output: 5, cost: 0.3 })).toEqual({
      input: 100,
      output: 5,
      cost: 0.3,
    });
    // pi 1.4 sends the breakdown object; its total is the dollars to keep.
    expect(
      readUsage({
        input: 100,
        output: 5,
        cost: { input: 0.1, output: 0.2, cacheRead: 0.05, cacheWrite: 0, total: 0.35 },
      }),
    ).toEqual({ input: 100, output: 5, cost: 0.35 });
    expect(readUsage({ input_tokens: 7, output_tokens: 3 })).toEqual({
      input: 7,
      output: 3,
      cost: null,
    });
  });

  it("sums a ticket's spend over every run, and stays null when none was priced", () => {
    const db = new ZelioDb(":memory:");
    const ticket = queued(db);
    for (const cost of [0.3, 0.12]) {
      const run = db.startAgentRun(ticket.id);
      db.finishAgentRun(run.id, {
        state: "completed",
        exit_code: 0,
        git_status: null,
        git_diff: null,
        error: null,
        cost,
      });
    }
    expect(db.ticketCost(ticket.id)).toBe(0.42);

    const unpriced = queued(db);
    const run = db.startAgentRun(unpriced.id);
    db.finishAgentRun(run.id, {
      state: "completed",
      exit_code: 0,
      git_status: null,
      git_diff: null,
      error: null,
    });
    // No price is not a price of zero.
    expect(db.ticketCost(unpriced.id)).toBeNull();
  });

  it("publishes and stores the live total while the run is still going", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const runtime: AgentRuntime = {
      spawn(): AgentRun {
        return {
          aborted: false,
          abort() {
            release();
          },
          events: (async function* () {
            yield { type: "usage", input: 120, output: 30, cost: null };
            await gate;
            yield { type: "settled" };
            yield { type: "exit", code: 0, stderr: "", timedOut: false };
          })(),
        };
      },
    };

    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      tokenPublishMs: 25,
    });

    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });

    // The run is held open, so a number on the row can only come from the live
    // write and not from the finish path that already has the final total.
    const live = await vi.waitFor(() => {
      const latest = db.latestAgentRun(ticket.id);
      if (latest?.state !== "running" || latest.input_tokens !== 120) {
        throw new Error("the live total was not stored yet");
      }
      return latest;
    });
    expect(live.output_tokens).toBe(30);

    // Reopening the ticket reads this row, so the same total survives a reload.
    const detail = await app.request(`http://${HOST}/api/tickets/${ticket.id}`, {
      headers: { host: HOST, "x-zelio-token": token },
    });
    const body = (await detail.json()) as {
      run: { state: string; input_tokens: number | null; output_tokens: number | null };
    };
    expect(body.run.state).toBe("running");
    expect(body.run.input_tokens).toBe(120);
    expect(body.run.output_tokens).toBe(30);

    release();
    const settled = await waitForRun(db, ticket.id);
    expect(settled.input_tokens).toBe(120);
    expect(settled.output_tokens).toBe(30);
  });
});

describe("starting a ticket", () => {
  it("runs the agent in the ticket worktree and records the diff", async () => {
    const repoRoot = repo();
    const remote = tempDir("zelio-run-remote-");
    git(remote, "init", "--bare", "-q");
    git(repoRoot, "remote", "add", "origin", remote);
    const gh = join(tempDir(), "gh");
    writeFileSync(gh, "#!/bin/sh\necho https://github.com/example/repo/pull/9\n");
    chmodSync(gh, 0o755);

    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    let seenCwd = "";
    let seenPrompt = "";

    const runtime: AgentRuntime = {
      spawn(cwd, prompt) {
        seenCwd = cwd;
        seenPrompt = prompt;
        return {
          aborted: false,
          abort() {},
          events: editingEvents(cwd),
        };
      },
    };

    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      ghCommand: gh,
      // Observe this run's facts without starting the single-use fixture again.
      retryPolicy: { breakerStalls: 1 },
    });
    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ticket: { state: string };
      worktree: { path: string };
      run: RunStatus;
    };
    expect(body.ticket.state).toBe("in_progress");
    expect(body.run.ticketId).toBe(ticket.id);
    expect(body.run.phase).toBe("running");

    const record = await waitForRun(db, ticket.id);
    expect(seenCwd).toBe(body.worktree.path);
    expect(seenPrompt).toContain("Add email digests");
    expect(seenPrompt).toContain("One digest per thread per day");
    // The run ended without reporting a status, so it is a stall and not a clean
    // finish: the work is real, and nothing told the board the ticket was done.
    expect(record.state).toBe("stalled");
    expect(record.error).toContain("without reporting a status");
    expect(record.git_status).toBe("");
    expect(record.git_diff).toContain("+changed by the ticket");
    const comments = db.listComments(ticket.id);
    const commitComment = comments.find((comment) => comment.author === "git");
    expect(commitComment).toMatchObject({ type: "system", author: "git" });
    expect(commitComment?.text).toContain("feat: update the readme");
    const prComment = comments.find((comment) => comment.author === "github");
    expect(prComment).toMatchObject({ type: "system", author: "github" });
    expect(prComment?.text).toContain("https://github.com/example/repo/pull/9");
    expect(db.getTicket(ticket.id)?.pr_url).toBe("https://github.com/example/repo/pull/9");
    // The run finishing does not move the card: only the agent may do that.
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(body.worktree.path).toContain(ticket.id);
  });

  it.each([
    { name: "a new PR across retries", previous: false, stored: false, number: 9, count: 1 },
    { name: "an existing PR", previous: true, stored: true, number: 9, count: 1 },
    {
      name: "a legacy timeline without pr_url",
      previous: true,
      stored: false,
      number: 9,
      count: 1,
    },
    { name: "a different PR", previous: true, stored: true, number: 10, count: 2 },
  ])(
    "deduplicates persisted announcements for $name",
    async ({ previous, stored, number, count }) => {
      const repoRoot = repo();
      const remote = tempDir("zelio-run-remote-");
      git(remote, "init", "--bare", "-q");
      git(repoRoot, "remote", "add", "origin", remote);
      const url = `https://github.com/example/repo/pull/${number}`;
      const previousUrl = "https://github.com/example/repo/pull/9";
      const gh = join(tempDir(), "gh");
      writeFileSync(gh, `#!/bin/sh\necho ${url}\n`);
      chmodSync(gh, 0o755);

      const db = new ZelioDb(":memory:");
      const token = generateToken();
      const ticket = queued(db);
      // These facts predate this manager, just as they would after a restart.
      if (previous) {
        db.addComment({
          ticket_id: ticket.id,
          type: "system",
          author: "github",
          text: `Pull request opened: ${previousUrl}`,
        });
      }
      if (stored) db.setPullRequest(ticket.id, previousUrl);

      const runtime: AgentRuntime = {
        spawn(cwd) {
          git(cwd, "push", "-q", "-u", "origin", "HEAD");
          return { aborted: false, abort() {}, events: silentEvents() };
        },
      };
      const app = createApp({
        db,
        token,
        port: PORT,
        repoRoot,
        runtime,
        ghCommand: gh,
        retryPolicy: { maxAttempts: previous ? 1 : 2 },
      });
      const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
        to: "in_progress",
      });
      expect(response.status).toBe(200);
      await waitFor(
        () =>
          db.latestAgentRun(ticket.id)?.state === "stalled" &&
          db.latestAgentRun(ticket.id)?.attempt === (previous ? 1 : 2),
        "all attempts to settle",
      );
      expect(db.latestAgentRun(ticket.id)?.attempt).toBe(previous ? 1 : 2);

      const announcements = db
        .listComments(ticket.id)
        .filter((comment) => comment.type === "system" && comment.author === "github");
      expect(announcements).toHaveLength(count);
      expect(announcements.at(-1)?.text).toBe(`Pull request opened: ${url}`);
      expect(db.getTicket(ticket.id)?.pr_url).toBe(url);
    },
  );

  it("records a commit while the run is still active, not only at the end", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const runtime: AgentRuntime = {
      spawn(cwd) {
        return {
          aborted: false,
          abort() {
            release();
          },
          events: (async function* events() {
            yield {
              type: "tool_start" as const,
              tool: "edit",
              args: { path: "README.md" },
              label: "Editing README.md",
            };
            writeFileSync(join(cwd, "README.md"), "live commit\n");
            git(cwd, "add", "README.md");
            git(cwd, "commit", "-qm", "feat: live commit");
            await gate;
            yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
          })(),
        };
      },
    };

    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      factsPollMs: 20,
      retryPolicy: { breakerStalls: 1 },
    });
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);

    await waitFor(
      () => db.listComments(ticket.id).some((comment) => comment.author === "git"),
      "the live commit comment",
    );
    expect(db.latestAgentRun(ticket.id)?.state).toBe("running");
    expect(db.listComments(ticket.id).find((comment) => comment.author === "git")?.text).toContain(
      "feat: live commit",
    );

    release();
    const record = await waitForRun(db, ticket.id);
    // The fixture never reports a status, so the run is a stall rather than a
    // clean finish: the commit is real, and nobody was told the ticket was done.
    expect(record.state).toBe("stalled");
    expect(db.listComments(ticket.id).filter((comment) => comment.author === "git")).toHaveLength(
      1,
    );
  });

  it("records a settled run as completed even though we killed the process", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    let ticketToken = "";
    let release: (() => void) | undefined;
    let aborted = false;

    const runtime: AgentRuntime = {
      spawn(_cwd, _prompt, options) {
        ticketToken = options?.env?.ZELIO_TICKET_TOKEN ?? "";
        return {
          get aborted() {
            return aborted;
          },
          abort() {
            aborted = true;
            release?.();
          },
          events: gatedEvents(
            {
              type: "tool_start",
              tool: "edit",
              args: { path: "README.md" },
              label: "Editing README.md",
            },
            // SIGTERM from our own settle abort; the work already succeeded.
            { type: "exit", code: 143, stderr: "", timedOut: false },
            (resolve) => {
              release = resolve;
              if (aborted) resolve();
            },
            "pnpm test",
          ),
        };
      },
    };

    const app = createApp({ db, token, port: PORT, repoRoot, runtime });
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);
    await waitFor(() => ticketToken !== "", "the run to mint a ticket token");

    db.addComment({
      ticket_id: ticket.id,
      type: "done",
      text: "Implemented. Verification: pnpm test — 1 passed.",
      author: "agent",
    });
    const verification = await app.request(`http://${HOST}/api/tickets/${ticket.id}/verification`, {
      method: "POST",
      headers: {
        host: HOST,
        "x-zelio-ticket-token": ticketToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        command: "pnpm test",
        outcome: "passed",
        acceptance: "verified",
      }),
    });
    expect(verification.status).toBe(200);

    const settled = await app.request(`http://${HOST}/api/tickets/${ticket.id}/status`, {
      method: "POST",
      headers: {
        host: HOST,
        "x-zelio-ticket-token": ticketToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ to: "review" }),
    });
    expect(settled.status).toBe(200);

    const record = await waitForRun(db, ticket.id);
    expect(record.state).toBe("completed");
    expect(record.exit_code).toBe(143);
    expect(record.error).toBeNull();
    expect(db.getTicket(ticket.id)?.state).toBe("review");
  });

  it("still fails a run the agent left without settling", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);

    const runtime: AgentRuntime = {
      spawn() {
        return {
          aborted: false,
          abort() {},
          events: gatedEvents(
            {
              type: "tool_start",
              tool: "edit",
              args: { path: "README.md" },
              label: "Editing README.md",
            },
            { type: "exit", code: 143, stderr: "killed", timedOut: false },
            (resolve) => {
              resolve();
            },
          ),
        };
      },
    };

    const app = createApp({ db, token, port: PORT, repoRoot, runtime });
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);

    const record = await waitForRun(db, ticket.id);
    expect(record.state).toBe("failed");
    expect(record.error).toContain("exited with code 143");
  });

  it("streams live activity to a board that joins the run", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    let release: (() => void) | undefined;
    let subscribed: (() => void) | undefined;

    const runtime: AgentRuntime = {
      spawn() {
        return {
          aborted: false,
          abort() {},
          // The output is emitted only after the board is listening, so this
          // test measures the stream rather than the replay of past statuses.
          events: streamingEvents(
            (resolve) => {
              release = resolve;
            },
            (resolve) => {
              subscribed = resolve;
            },
          ),
        };
      },
    };

    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      retryPolicy: { breakerStalls: 1 },
    });
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);
    await waitFor(() => typeof release === "function", "the fake run to start");

    // The board does not read a content stream: it polls the snapshot the tick
    // points at. The live trace is in runStatuses.
    release?.();
    const run = await vi.waitFor(
      async () => {
        const response = await app.request(`http://${HOST}/api/snapshot`, {
          headers: { host: HOST, "x-zelio-token": token },
        });
        const body = (await response.json()) as {
          runStatuses?: Array<{
            ticketId: string;
            label?: string;
            tail?: string[];
            actions?: Array<Record<string, unknown>>;
          }>;
        };
        const found = body.runStatuses?.find((item) => item.ticketId === ticket.id);
        if (!found?.tail?.join("\n").includes("PASS src/top-bar.test.tsx")) {
          throw new Error("the run tail has not arrived yet");
        }
        return found;
      },
      { timeout: 15_000, interval: 10 },
    );
    await waitFor(() => typeof subscribed === "function", "the run to hold");
    subscribed?.();
    await waitForRun(db, ticket.id);

    expect(run).toMatchObject({ label: "Running pnpm test" });
    const joined = (run.tail ?? []).join("\n");
    expect(joined).toContain("PASS src/top-bar.test.tsx");
    expect(joined).toContain("…");
    expect(joined).not.toContain("x".repeat(500));
    // The trace is on the same run: one row for the call, named and running.
    expect(run.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Bash", detail: "pnpm test", state: "running" }),
      ]),
    );
  });

  it("reopens implementation after a pending validation command reports failure", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    const runtime: AgentRuntime = {
      spawn() {
        return {
          aborted: false,
          abort() {},
          events: (async function* () {
            yield {
              type: "tool_start" as const,
              tool: "bash",
              args: { command: "pnpm check" },
              label: "Running pnpm check",
            };
            yield {
              type: "tool_output" as const,
              tool: "bash",
              text: "type error in feature.ts\\n",
            };
            yield { type: "tool_end" as const, tool: "bash", isError: true };
            yield {
              type: "tool_start" as const,
              tool: "edit",
              args: { path: "feature.ts" },
              label: "Editing feature.ts",
            };
            yield { type: "tool_end" as const, tool: "edit", isError: false };
            yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
          })(),
        };
      },
    };

    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      retryPolicy: { maxAttempts: 1 },
    });
    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });
    await waitForRun(db, ticket.id);
    const response = await app.request(`http://${HOST}/api/snapshot`, {
      headers: { host: HOST, "x-zelio-token": token },
    });
    const snapshot = (await response.json()) as {
      runStatuses: Array<{
        ticketId: string;
        executionPhase?: string;
        actions: Array<Record<string, unknown>>;
      }>;
    };
    const run = snapshot.runStatuses.find((item) => item.ticketId === ticket.id);
    expect(run?.executionPhase).toBe("implement");
    expect(run?.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "Bash",
          state: "failed",
          output: expect.stringContaining("type error in feature.ts"),
        }),
        expect.objectContaining({ name: "Edit", state: "done" }),
      ]),
    );
  });

  it("keeps a failed tool's output under its row on the final status", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);

    const runtime: AgentRuntime = {
      spawn() {
        return {
          aborted: false,
          abort() {},
          events: (async function* () {
            yield {
              type: "tool_start" as const,
              tool: "bash",
              args: { command: "pnpm test" },
              label: "Running pnpm test",
            };
            yield {
              type: "tool_output" as const,
              tool: "bash",
              text: "FAIL src/app.test.ts\nExpected 2, received 1\n",
            };
            yield { type: "tool_end" as const, tool: "bash", isError: true };
            yield { type: "settled" as const };
            yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
          })(),
        };
      },
    };

    const app = createApp({ db, token, port: PORT, repoRoot, runtime });
    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });
    await waitForRun(db, ticket.id);

    // The final status replay is the run's last evidence, so a window opened
    // after the process ended still sees which call failed and why.
    const run = await vi.waitFor(
      async () => {
        const response = await app.request(`http://${HOST}/api/snapshot`, {
          headers: { host: HOST, "x-zelio-token": token },
        });
        const body = (await response.json()) as {
          runStatuses?: Array<{
            ticketId: string;
            tail?: string[];
            actions?: Array<Record<string, unknown>>;
          }>;
        };
        const found = body.runStatuses?.find((item) => item.ticketId === ticket.id);
        if (!found) throw new Error("the run is not in the snapshot yet");
        return found;
      },
      { timeout: 15_000, interval: 10 },
    );

    expect(run.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Bash", detail: "pnpm test", state: "failed" }),
      ]),
    );
    expect((run.tail ?? []).join("\n")).toContain("FAIL src/app.test.ts");
  });

  it("cancels the process but keeps the worktree", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    let release: (() => void) | undefined;
    let aborted = false;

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
          events: gatedEvents(
            {
              type: "tool_start",
              tool: "edit",
              args: { path: "README.md" },
              label: "Editing README.md",
            },
            { type: "exit", code: null, stderr: "", timedOut: false },
            (resolve) => {
              release = resolve;
            },
          ),
        };
      },
    };

    const app = createApp({ db, token, port: PORT, repoRoot, runtime });
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    const body = (await started.json()) as { worktree: { path: string } };
    await waitFor(() => typeof release === "function", "the fake run to start");

    const cancelled = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "cancelled",
    });
    expect(cancelled.status).toBe(200);
    expect(aborted).toBe(true);

    const record = await waitForRun(db, ticket.id);
    expect(record.state).toBe("cancelled");
    expect(db.getTicket(ticket.id)?.state).toBe("cancelled");
    expect(existsSync(body.worktree.path)).toBe(true);
  });
});

describe("retrying a stall", () => {
  it("retries once in the same worktree, then asks instead of retrying again", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    const prompts: string[] = [];
    const worktrees: string[] = [];

    const runtime: AgentRuntime = {
      spawn(cwd, prompt) {
        prompts.push(prompt);
        worktrees.push(cwd);
        const attempt = prompts.length;
        return {
          aborted: false,
          abort() {},
          events: (async function* events() {
            writeFileSync(join(cwd, "README.md"), `attempt ${attempt}\n`);
            if (attempt === 2) {
              git(cwd, "add", "README.md");
              git(cwd, "commit", "-qm", "feat: preserve partial work");
            }
            // Neither attempt reports, including after a useful commit.
            yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
          })(),
        };
      },
    };

    const app = createApp({ db, token, port: PORT, repoRoot, runtime });
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);

    await waitFor(() => {
      const run = db.latestAgentRun(ticket.id);
      return run?.attempt === 2 && run.state === "stalled";
    }, "the second attempt to give up");

    const record = db.latestAgentRun(ticket.id);
    expect(prompts).toHaveLength(2);
    // Same checkout, not a fresh one: the first attempt's work is the input to
    // the second, and a new worktree would throw it away.
    expect(worktrees[1]).toBe(worktrees[0]);
    expect(prompts[1]).toContain("This is a retry");
    // Whatever the first attempt left uncommitted is committed, not lost.
    expect(git(worktrees[0] ?? repoRoot, "log", "--oneline")).toContain(
      "wip: attempt 1 ended without reporting",
    );
    expect(git(worktrees[0] ?? repoRoot, "log", "--oneline")).toContain(
      "feat: preserve partial work",
    );

    expect(record?.attempt).toBe(2);
    expect(record?.state).toBe("stalled");

    // Two attempts and no report: preserve the work and describe the observed
    // reporting failure without guessing at its cause.
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.getTicket(ticket.id)?.blocker_reason).toBeNull();
    const comments = db.listComments(ticket.id);
    expect(comments.some((comment) => comment.text.includes("Attempt 1 of 2"))).toBe(true);
    expect(comments.filter((comment) => comment.type === "blocker")).toHaveLength(0);
    const notice = comments.find((comment) =>
      comment.text.startsWith("Execution needs attention:"),
    );
    expect(notice?.author).toBe("zelio");
    expect(notice?.text).toContain("ended 2 times without reporting a status");
    expect(notice?.text).toContain("worktree is preserved");
    expect(notice?.text).toContain("run's finish reporting and trace");
    expect(notice?.text).toContain("continue its original acceptance criteria");
    expect(notice?.text).not.toMatch(/split|too large/);
  });

  it("stops retrying when the board itself looks unhealthy", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    let spawns = 0;

    const runtime: AgentRuntime = {
      spawn() {
        spawns += 1;
        return {
          aborted: false,
          abort() {},
          events: silentEvents(),
        };
      },
    };

    // One stall is enough to close a breaker this test asks about: a dead key
    // fails every ticket the same way, so the second attempt buys nothing.
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      retryPolicy: { breakerStalls: 1 },
    });
    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });

    const record = await waitForRun(db, ticket.id);
    expect(spawns).toBe(1);
    expect(record.state).toBe("stalled");
    expect(record.error).toContain("harness looks unhealthy");
    // The ticket is not blamed for the machine: it stays where it is, with the
    // stall badge, and no blocker claims the ticket is too large.
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.listComments(ticket.id).filter((comment) => comment.type === "blocker")).toHaveLength(
      0,
    );
  });
});

describe("a restart", () => {
  it("resumes the killed run's conversation in the same worktree", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    // The state a restart leaves behind: the card says it is running, the record
    // still says `running`, and the process that was doing the work is gone.
    db.transition(ticket.id, "in_progress");
    const killed = db.startAgentRun(ticket.id);
    const first = await ensureWorktree(repoRoot, ticket.id);

    const worktrees: string[] = [];
    const prompts: string[] = [];
    let release: (() => void) | undefined;
    const runtime: AgentRuntime = {
      spawn(cwd, prompt) {
        worktrees.push(cwd);
        prompts.push(prompt);
        return {
          aborted: false,
          abort() {
            release?.();
          },
          events: gatedEvents(
            {
              type: "tool_start",
              tool: "edit",
              args: { path: "README.md" },
              label: "Editing README.md",
            },
            { type: "exit", code: 143, stderr: "", timedOut: false },
            (resolve) => {
              release = resolve;
            },
          ),
        };
      },
    };

    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      indexOnStart: false,
      mergePollMs: 0,
    });

    await waitFor(() => worktrees.length === 1, "the resumed run to spawn");
    // Same checkout as the killed run: the work in progress is what a resume
    // continues, not something a fresh worktree would throw away.
    expect(worktrees[0]).toBe(first.path);
    // The conversation is the brief. Repeating it would ask for a restart.
    expect(prompts[0]).toBe(RESUME_PROMPT);

    const resumed = db.latestAgentRun(ticket.id);
    // A restart is a continuation, not a new attempt: the card keeps its budget.
    expect(resumed?.attempt).toBe(1);
    expect(resumed?.resume_count).toBe(1);
    expect(resumed?.session_id).toBe(killed.session_id);
    expect(resumed?.state).toBe("running");
    // A restart is not a decision to move the card.
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    // The dead record is closed instead of claiming to run beside the resume.
    expect(db.getAgentRun(killed.id)?.state).toBe("stalled");
    expect(db.getAgentRun(killed.id)?.error).toContain("restarted");

    const comments = db.listComments(ticket.id);
    expect(
      comments.some(
        (comment) =>
          comment.type === "system" && comment.text.includes("Resuming it from its last turn"),
      ),
    ).toBe(true);
    // The board does not claim the ticket finished: the run was interrupted.
    expect(
      comments.some(
        (comment) => comment.type === "done" || comment.text.toLowerCase().includes("finished"),
      ),
    ).toBe(false);

    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "cancelled" });
    const ending = await waitForRun(db, ticket.id);
    expect(ending.state).toBe("cancelled");
  });

  it("does not resume a ticket whose attempts and resumes are spent", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    db.transition(ticket.id, "in_progress");
    const first = db.startAgentRun(ticket.id, 1);
    db.finishAgentRun(first.id, {
      state: "stalled",
      exit_code: 0,
      git_status: null,
      git_diff: null,
      error: "the agent finished without reporting a status",
    });
    // The last allowed attempt, already resumed as often as a restart may.
    db.startAgentRun(ticket.id, 2, null, { resumeCount: MAX_RESUMES });

    let spawns = 0;
    const runtime: AgentRuntime = {
      spawn() {
        spawns += 1;
        throw new Error("the exhausted ticket must not start a third attempt");
      },
    };
    createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      retryPolicy: { maxAttempts: 2 },
      indexOnStart: false,
      mergePollMs: 0,
    });

    await waitFor(
      () =>
        db
          .listComments(ticket.id)
          .some((comment) => comment.text.startsWith("Execution needs attention:")),
      "the execution notice",
    );
    // Nothing is running on the ticket, so runningCount() stays 0.
    expect(spawns).toBe(0);
    expect(db.latestAgentRun(ticket.id)?.attempt).toBe(2);
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.getTicket(ticket.id)?.blocker_kind).toBeNull();
    expect(db.listComments(ticket.id).some((comment) => comment.type === "blocker")).toBe(false);
  });

  it("does not resume a run that already failed or was cancelled", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();

    const failed = queued(db);
    db.transition(failed.id, "in_progress");
    const failedRun = db.startAgentRun(failed.id);
    db.finishAgentRun(failedRun.id, {
      state: "failed",
      exit_code: null,
      git_status: null,
      git_diff: null,
      error: "the harness could not start: spawn pi ENOENT",
    });

    const cancelled = queued(db);
    db.transition(cancelled.id, "in_progress");
    const cancelledRun = db.startAgentRun(cancelled.id);
    db.finishAgentRun(cancelledRun.id, {
      state: "cancelled",
      exit_code: null,
      git_status: null,
      git_diff: null,
      error: null,
    });

    let spawns = 0;
    const runtime: AgentRuntime = {
      spawn() {
        spawns += 1;
        throw new Error("an ended run must not resume on its own");
      },
    };
    createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      indexOnStart: false,
      mergePollMs: 0,
    });

    // Give the reconcile pass, which is asynchronous, room to finish.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(spawns).toBe(0);
    expect(db.latestAgentRun(failed.id)?.state).toBe("failed");
    expect(db.latestAgentRun(cancelled.id)?.state).toBe("cancelled");
    expect(db.getTicket(failed.id)?.state).toBe("in_progress");
    expect(db.getTicket(cancelled.id)?.state).toBe("in_progress");
  });

  it("stays in progress with a comment when the worktree cannot be prepared", async () => {
    // A root that is not a git repository: the resume has nowhere to work.
    const repoRoot = tempDir("zelio-run-broken-");
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    db.transition(ticket.id, "in_progress");
    db.startAgentRun(ticket.id);

    let spawns = 0;
    const runtime: AgentRuntime = {
      spawn() {
        spawns += 1;
        throw new Error("no worktree means no run");
      },
    };
    createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      indexOnStart: false,
      mergePollMs: 0,
    });

    await waitFor(
      () =>
        db
          .listComments(ticket.id)
          .some(
            (comment) => comment.type === "system" && comment.text.includes("could not be resumed"),
          ),
      "the resume failure comment",
    );
    expect(spawns).toBe(0);
    // No attempt 2 exists, so nothing claims the ticket is being worked on.
    expect(db.latestAgentRun(ticket.id)?.attempt).toBe(1);
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
  });

  it("leaves a finished run alone", () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    db.transition(ticket.id, "in_progress");
    const run = db.startAgentRun(ticket.id);
    db.finishAgentRun(run.id, {
      state: "failed",
      exit_code: 1,
      git_status: null,
      git_diff: null,
      error: "the agent timed out",
    });

    createApp({ db, token, port: PORT, repoRoot, indexOnStart: false, mergePollMs: 0 });

    // A failure already explains itself; a restart must not relabel it.
    expect(db.latestAgentRun(ticket.id)?.state).toBe("failed");
  });
});

describe("run activity on the board", () => {
  it("reads a live token total off the run status", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading src/server/app.ts",
          tool: "read",
          startedAt: Date.now(),
          phase: "running",
          tokens: { input: 1162, output: 2 },
        },
      }),
    });

    expect(readRunStatus(event)?.tokens).toEqual({ input: 1162, output: 2, cost: null });
  });

  it("ignores a half-written token total instead of showing a wrong number", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading",
          startedAt: Date.now(),
          phase: "running",
          tokens: { input: 1162 },
        },
      }),
    });

    expect(readRunStatus(event)?.tokens).toBeUndefined();
  });

  it("puts the run's own cost on the card, not only inside the ticket", () => {
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading src/server/app.ts",
          tool: "read",
          startedAt: Date.now(),
          phase: "running",
          tokens: { input: 1162, output: 2, cost: 0.42 },
        },
      }),
    );

    expect(html).toContain("$0.42");
    expect(html).toContain('data-run-cost="0.42"');
  });

  it("shows a run's token counts in place of a cost it never reported", () => {
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading src/server/app.ts",
          tool: "read",
          startedAt: Date.now(),
          phase: "done",
          tokens: { input: 1162, output: 2, cost: null },
        },
      }),
    );

    expect(html).toContain("1.2k in / 2 out tokens");
    expect(html).toContain('data-run-cost="none"');
    expect(html).not.toContain("Cost not reported");
    expect(html).not.toContain("$0.00");
  });

  it("says a run's cost was not reported when it has neither cost nor tokens", () => {
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading src/server/app.ts",
          tool: "read",
          startedAt: Date.now(),
          phase: "done",
          tokens: { input: 0, output: 0, cost: null },
        },
      }),
    );

    expect(html).toContain("Cost not reported");
    expect(html).not.toContain("$0.00");
  });

  it("reads the last terminal lines from the event stream", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Running tests",
          tool: "bash",
          startedAt: Date.now(),
          phase: "running",
          tail: ["PASS src/app.test.ts", "3 passed"],
        },
      }),
    });

    expect(readRunStatus(event)?.tail).toEqual(["PASS src/app.test.ts", "3 passed"]);
  });

  it("reads the action trace off the event stream, failed output included", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Thinking",
          tool: null,
          startedAt: Date.now(),
          phase: "running",
          actions: [
            {
              id: "action-1",
              tool: "bash",
              name: "Bash",
              detail: "pnpm test",
              label: "Running pnpm test",
              state: "failed",
              startedAt: 1_000,
              endedAt: 9_000,
              output: "FAIL src/app.test.ts",
            },
            // A malformed row is dropped; the trace still keeps the real one.
            { id: 7, label: null },
          ],
        },
      }),
    });

    expect(readRunStatus(event)?.actions).toEqual([
      {
        id: "action-1",
        tool: "bash",
        name: "Bash",
        detail: "pnpm test",
        label: "Running pnpm test",
        state: "failed",
        startedAt: 1_000,
        endedAt: 9_000,
        output: "FAIL src/app.test.ts",
      },
    ]);
  });

  it("reads the run's end time from the event stream", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Run finished",
          tool: null,
          startedAt: 1_000,
          endedAt: 61_000,
          phase: "done",
        },
      }),
    });

    expect(readRunStatus(event)?.endedAt).toBe(61_000);
  });

  it("shows a run's elapsed time in seconds, minutes and hours without padding", () => {
    const startedAt = Date.now() - 60 * 60_000;
    const htmlFor = (elapsedMs: number) =>
      renderToStaticMarkup(
        createElement(RunActivity, {
          run: {
            ticketId: "T-123",
            runId: "run1",
            label: "Run finished",
            tool: null,
            startedAt,
            endedAt: startedAt + elapsedMs,
            phase: "done",
          },
        }),
      );

    expect(htmlFor(45_000)).toContain("· 45s");
    expect(htmlFor(125_000)).toContain("· 2m 5s");
    expect(htmlFor(125_000)).not.toContain("02m");
    expect(htmlFor(125_000)).not.toContain("05s");
    expect(htmlFor(3_725_000)).toContain("· 1h 2m 5s");
    expect(htmlFor(65_000)).toContain("· 1m 5s");
  });

  it("reads a backwards clock as 0s rather than a negative duration", () => {
    const startedAt = Date.now();
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run1",
          label: "Run finished",
          tool: null,
          startedAt,
          // Clock skew: the stamp on the end is older than the start.
          endedAt: startedAt - 5_000,
          phase: "done",
        },
      }),
    );

    expect(html).toContain("· 0s");
    expect(html).not.toContain("-0s");
    expect(html).not.toMatch(/·\s*[-\u2212]/);
  });

  it("freezes a finished run's duration instead of counting after it ended", () => {
    const endedAt = Date.now() - 60_000;
    const startedAt = endedAt - 125_000;
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Run finished",
          tool: null,
          startedAt,
          endedAt,
          phase: "done",
        },
      }),
    );

    expect(html).toContain("Run finished");
    expect(html).toContain("· 2m 5s");
  });

  it("keeps a finished run frozen at its endedAt while a newer run is live", () => {
    vi.useFakeTimers();
    try {
      const now = new Date("2024-01-01T00:00:00Z").getTime();
      vi.setSystemTime(now);
      const finished = {
        ticketId: "T-123",
        runId: "run1",
        label: "Run finished",
        tool: null,
        startedAt: now - 45_000,
        endedAt: now,
        phase: "done" as const,
      };
      const render = () => renderToStaticMarkup(createElement(RunActivity, { run: finished }));

      expect(render()).toContain("· 45s");
      // An hour later the finished run still reports the span it really took,
      // even though a newer run would by now be live beside it.
      vi.setSystemTime(now + 60 * 60_000);
      expect(render()).toContain("· 45s");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the live label without calling it ticket status", () => {
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading README.md",
          tool: "read",
          startedAt: Date.now(),
          phase: "running",
        },
      }),
    );

    expect(html).toContain("Reading README.md");
    expect(html).toContain('data-run-phase="running"');
    expect(html).toContain("animate-spin");
  });

  it("keeps a stall a stall instead of reading it as running", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "No status reported",
          tool: null,
          startedAt: Date.now(),
          phase: "stalled",
        },
      }),
    });

    // A phase the client does not recognise is read as `running`, which would
    // put a spinner on a card with nothing behind it: the bug this fixes.
    expect(readRunStatus(event)?.phase).toBe("stalled");

    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "No status reported",
          tool: null,
          startedAt: Date.now(),
          phase: "stalled",
        },
      }),
    );

    expect(html).toContain("No status reported");
    expect(html).toContain('data-run-phase="stalled"');
    expect(html).not.toContain("animate-spin");
  });

  it("counts attempts on the card instead of hiding the retry", () => {
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-2",
          label: "Attempt 2 of 2",
          tool: null,
          startedAt: Date.now(),
          phase: "running",
          attempt: 2,
          attempts: 2,
        },
      }),
    );

    expect(html).toContain("2 of 2");
  });

  it("offers the one move a person can make on a stalled card", () => {
    const stalled: RunStatus = {
      ticketId: "T-1",
      runId: "run-1",
      label: "No status reported",
      tool: null,
      startedAt: Date.now(),
      phase: "stalled",
      error: "the agent finished without reporting a status",
    };

    const card = (phase: RunStatus["phase"]) =>
      renderToStaticMarkup(
        createElement(TicketCard, {
          ticket: {
            id: "T-1",
            title: "Add email digests",
            goal: "One digest per thread per day",
            out_of_scope: "Per-user frequency",
            acceptance: "3 comments produce 1 digest",
            likely_files: ["src/digest/"],
            attachments: [],
            state: "in_progress",
            profile: "developer",
            blocker_kind: null,
            blocker_reason: null,
            blocker_unblock: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            confirmed_at: new Date().toISOString(),
          },
          run: { ...stalled, phase },
          onMove: () => undefined,
        }),
      );

    // Nothing is running, so the card cannot only describe the problem: the
    // diff is sitting in the worktree and review is one click away.
    expect(card("stalled")).toContain("Move to review");
    expect(card("running")).not.toContain("Move to review");
  });
});

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-harness.mjs", import.meta.url));

/** Captures what the manager asks the runtime to spawn, without spawning. */
function capturingRuntime() {
  const calls: { prompt: string; options?: AgentSpawnOptions }[] = [];
  const runtime: AgentRuntime = {
    spawn(_cwd, prompt, options = {}) {
      calls.push({ prompt, options });
      return {
        aborted: false,
        abort() {},
        events: (async function* () {
          yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
        })(),
      };
    },
  };
  return { calls, runtime };
}

function queuedAs(db: ZelioDb, profile: string): Ticket {
  const ticket = db.createTicket({
    title: "Add email digests",
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    likely_files: ["src/digest/"],
  });
  db.confirmTicket(ticket.id);
  return db.transition(ticket.id, "queued", { profile });
}

/** A harness command that records which profile's command really ran. */
function markingHarness(dir: string, name: string, marker: string, mark: string): string {
  const file = join(dir, name);
  writeFileSync(
    file,
    `#!/bin/sh\necho ${JSON.stringify(mark)} >> ${JSON.stringify(marker)}\nexec ${JSON.stringify(
      process.execPath,
    )} ${JSON.stringify(FIXTURE)} "$@"\n`,
  );
  chmodSync(file, 0o755);
  return file;
}

describe("profile prompts", () => {
  it("appends the developer's extra prompt after the unchanged base prompt", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    db.updateProfile("developer", { extraPrompt: "Prefer the existing mailer queue." });
    const token = generateToken();
    const ticket = queued(db);
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(response.status).toBe(200);
    await waitFor(() => calls.length > 0, "the run to spawn");

    const system = calls[0]?.options?.systemPrompt ?? "";
    expect(system.slice(0, CODING_AGENT_PROMPT.length)).toBe(CODING_AGENT_PROMPT);
    const extraAt = system.indexOf("<extra-instructions>");
    expect(extraAt).toBeGreaterThan(CODING_AGENT_PROMPT.length);
    expect(system.indexOf("You own exactly one ticket in one git worktree")).toBeLessThan(extraAt);
    expect(system.indexOf("report_result")).toBeLessThan(extraAt);
    expect(system).toContain("Prefer the existing mailer queue.");
  });

  it("names AGENTS.md without pasting it when the harness loads it itself", async () => {
    const repoRoot = repo();
    writeFileSync(join(repoRoot, "AGENTS.md"), "MARKER: run pnpm check before handoff.\n");
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    const { calls, runtime } = capturingRuntime();
    // Codex's runtime says it reads AGENTS.md into the session on its own.
    runtime.instructionFilesFromHarness = () => ["AGENTS.md"];
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });
    await waitFor(() => calls.length > 0, "the run to spawn");

    const system = calls[0]?.options?.systemPrompt ?? "";
    expect(system).not.toContain("MARKER: run pnpm check");
    expect(system).toContain("AGENTS.md is already in this session");
    expect(system).toContain("the board rules win");
  });

  it("pastes AGENTS.md for a harness that does not load it", async () => {
    const repoRoot = repo();
    writeFileSync(join(repoRoot, "AGENTS.md"), "MARKER: run pnpm check before handoff.\n");
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });
    await waitFor(() => calls.length > 0, "the run to spawn");

    const system = calls[0]?.options?.systemPrompt ?? "";
    expect(system).toContain("MARKER: run pnpm check");
    expect(system).not.toContain("already in this session");
  });

  it("loads the shell guard for a developer ticket run", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });
    await waitFor(() => calls.length > 0, "the developer run to spawn");

    expect(calls[0]?.options?.shellGuard).toBe(true);
  });

  it("keeps the shell guard off a reviewer run", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queuedAs(db, "developer");
    db.transition(ticket.id, "in_progress");
    db.transition(ticket.id, "review");
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    await post(app, `/api/tickets/${ticket.id}/comments`, token, {
      text: "@reviewer please check the retry path",
    });
    await waitFor(() => calls.length > 0, "the review to spawn");

    expect(calls[0]?.options?.shellGuard).toBe(false);
  });

  it("leaves the system prompt untouched when the extra prompt is empty", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });
    await waitFor(() => calls.length > 0, "the run to spawn");

    // Today the manager leaves the choice to the runtime, which applies
    // CODING_AGENT_PROMPT. Empty must stay byte-identical to that.
    expect(calls[0]?.options?.systemPrompt).toBeUndefined();
  });

  it("keeps the reviewer's read-only base before its extra instructions", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    db.updateProfile("reviewer", { extraPrompt: "Check the migration order too." });
    const token = generateToken();
    const ticket = queuedAs(db, "developer");
    db.transition(ticket.id, "in_progress");
    db.transition(ticket.id, "review");
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    const response = await post(app, `/api/tickets/${ticket.id}/comments`, token, {
      text: "@reviewer please check the retry path",
    });
    expect(response.status).toBe(201);
    await waitFor(() => calls.length > 0, "the review to spawn");

    const system = calls[0]?.options?.systemPrompt ?? "";
    expect(system.slice(0, REVIEW_AGENT_PROMPT.length)).toBe(REVIEW_AGENT_PROMPT);
    const extraAt = system.indexOf("<extra-instructions>");
    expect(extraAt).toBeGreaterThan(REVIEW_AGENT_PROMPT.length);
    expect(system.indexOf("You are read-only")).toBeLessThan(extraAt);
    expect(system).toContain("Check the migration order too.");
  });

  it("spawns the reviewer with REVIEW_AGENT_PROMPT when it has no extra prompt", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queuedAs(db, "developer");
    db.transition(ticket.id, "in_progress");
    db.transition(ticket.id, "review");
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    await post(app, `/api/tickets/${ticket.id}/comments`, token, {
      text: "@reviewer please check the retry path",
    });
    await waitFor(() => calls.length > 0, "the review to spawn");

    expect(calls[0]?.options?.systemPrompt).toBe(REVIEW_AGENT_PROMPT);
  });
});

describe("per-profile harnesses", () => {
  it("runs at the effort the card chose, over the profile's own level", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    db.updateProfile("developer", { thinking: "low" });
    const token = generateToken();
    const { calls, runtime } = capturingRuntime();
    const ticket = db.createTicket({
      title: "Reconnect the socket after a drop",
      goal: "The board comes back without a reload",
      out_of_scope: "Offline writes",
      acceptance: "Killing the socket reconnects within a second",
      likely_files: ["src/web/lib/api.ts"],
      thinking: "high",
    });
    db.confirmTicket(ticket.id);
    db.transition(ticket.id, "queued", { profile: "developer" });
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });
    await waitFor(() => calls.length > 0, "the run to spawn");

    expect(calls[0]?.options?.thinking).toBe("high");
  });

  it("runs on the model the card chose, over the profile's own", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    db.updateProfile("developer", { model: "profile-model" });
    const token = generateToken();
    const { calls, runtime } = capturingRuntime();
    const ticket = db.createTicket({
      title: "Reconnect the socket after a drop",
      goal: "The board comes back without a reload",
      out_of_scope: "Offline writes",
      acceptance: "Killing the socket reconnects within a second",
      likely_files: ["src/web/lib/api.ts"],
      model: "card-model",
    });
    db.confirmTicket(ticket.id);
    db.transition(ticket.id, "queued", { profile: "developer" });
    const app = createApp({ db, token, port: PORT, repoRoot, runtime });

    await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "in_progress" });
    await waitFor(() => calls.length > 0, "the run to spawn");

    expect(calls[0]?.options?.model).toBe("card-model");
  });

  it("spawns each profile's own harness command", async () => {
    const repoRoot = repo();
    const marker = join(tempDir(), "harnesses.log");
    const dir = tempDir();
    const developerHarness = markingHarness(dir, "harness-dev", marker, "developer");
    const testerHarness = markingHarness(dir, "harness-tester", marker, "tester");

    const db = new ZelioDb(":memory:");
    db.updateProfile("developer", { harness: developerHarness });
    db.updateProfile("tester", { harness: testerHarness, thinking: "low" });
    const token = generateToken();
    const first = queuedAs(db, "developer");
    const second = queuedAs(db, "tester");
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      retryPolicy: { maxAttempts: 1 },
    });

    await post(app, `/api/tickets/${first.id}/transition`, token, { to: "in_progress" });
    await post(app, `/api/tickets/${second.id}/transition`, token, { to: "in_progress" });
    await waitForRun(db, first.id);
    await waitForRun(db, second.id);

    const marks = readFileSync(marker, "utf8").split("\n").filter(Boolean);
    expect(marks).toContain("developer");
    expect(marks).toContain("tester");
  });

  it("records a failed run when a profile's harness does not exist", async () => {
    const repoRoot = repo();
    const missing = join(tempDir(), "no-such-harness");
    const db = new ZelioDb(":memory:");
    db.updateProfile("tester", { harness: missing });
    const token = generateToken();
    const ticket = queuedAs(db, "tester");
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      retryPolicy: { maxAttempts: 1 },
    });

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(response.status).toBe(200);

    const record = await waitForRun(db, ticket.id);
    expect(record.state).toBe("failed");
    expect(record.error).toContain("the harness could not start");
    expect(record.error).toContain("ENOENT");
    // The server is still serving after the failed spawn.
    const tickets = await app.request(`http://${HOST}/api/tickets`, {
      headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
    });
    expect(tickets.status).toBe(200);
  });
});
