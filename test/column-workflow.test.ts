import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { CODING_AGENT_PROMPT, buildSystemPrompt } from "../src/run/prompt.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { Column } from "../src/web/components/column.js";
import { COLUMNS } from "../src/web/components/columns.js";
import { ColumnWorkflowDialog } from "../src/web/components/column-workflow.js";

const PORT = 7480;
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

function tempDir(prefix = "zelio-workflow-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repo(): string {
  const dir = tempDir("zelio-workflow-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(repoRoot?: string) {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const runtime: AgentRuntime = {
    spawn() {
      return { aborted: false, abort() {}, events: idleEvents() };
    },
  };
  const app = createApp({ db, token, port: PORT, repoRoot, runtime });
  return { db, token, app };
}

async function* idleEvents(): AsyncGenerator<AgentEvent> {
  yield { type: "exit", code: 0, stderr: "", timedOut: false };
}

function workflows(app: ReturnType<typeof createApp>, token: string) {
  return app.request(`http://${HOST}/api/workflows`, {
    headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
  });
}

function saveWorkflow(
  app: ReturnType<typeof createApp>,
  token: string,
  column: string,
  body: unknown,
) {
  return app.request(`http://${HOST}/api/workflows/${column}`, {
    method: "PUT",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function transition(
  app: ReturnType<typeof createApp>,
  token: string,
  ticketId: string,
  body: unknown,
) {
  return app.request(`http://${HOST}/api/tickets/${ticketId}/transition`, {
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

/** A ticket that has passed the spec gate and is waiting for a slot. */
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

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    // oxlint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${label} never happened`);
}

async function waitForRun(db: ZelioDb, ticketId: string) {
  for (let i = 0; i < 200; i++) {
    const run = db.latestAgentRun(ticketId);
    if (run && run.state !== "running") return run;
    // oxlint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`run for ${ticketId} never settled`);
}

/**
 * A runtime that records the system prompt it was handed and holds the run open
 * until the test releases it. The run is capped at one attempt by the caller, so
 * a stall here ends the run instead of spawning another one.
 */
function promptRuntime() {
  let release: (() => void) | undefined;
  const spawns: { prompt: string; options: AgentSpawnOptions }[] = [];

  const runtime: AgentRuntime = {
    spawn(_cwd, prompt, options = {}) {
      spawns.push({ prompt, options });
      let aborted = false;
      return {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          release?.();
        },
        events: (async function* () {
          yield { type: "tool_start", tool: "edit", args: {}, label: "Editing README.md" };
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          yield { type: "exit", code: 0, stderr: "", timedOut: false };
        })() as AsyncGenerator<AgentEvent>,
      };
    },
  };

  return { runtime, spawns, release: () => release?.() };
}

describe("the column workflow API", () => {
  it("stores the exact text and returns it from the board", async () => {
    const { app, token } = setup();
    const text = "Always run pnpm check before reporting. Leave the lockfile alone.";

    const put = await saveWorkflow(app, token, "in_progress", { prompt: text });
    expect(put.status).toBe(200);

    const response = await workflows(app, token);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { workflows: Record<string, string> };
    expect(body.workflows.in_progress).toBe(text);
  });

  it("refuses a column the board does not have", async () => {
    const { app, token } = setup();
    const response = await saveWorkflow(app, token, "nope", { prompt: "anything" });
    expect(response.status).toBe(400);
  });

  it("clears the instructions when the text is blank", async () => {
    const { app, token } = setup();
    await saveWorkflow(app, token, "in_progress", { prompt: "Run the tests." });

    const cleared = await saveWorkflow(app, token, "in_progress", { prompt: "   " });
    expect(cleared.status).toBe(200);

    const response = await workflows(app, token);
    const body = (await response.json()) as { workflows: Record<string, string> };
    expect(body.workflows.in_progress).toBeUndefined();
  });
});

describe("the column workflow's system prompt", () => {
  it("is exactly CODING_AGENT_PROMPT when nothing is saved", () => {
    expect(buildSystemPrompt("in_progress", "")).toBe(CODING_AGENT_PROMPT);
    expect(buildSystemPrompt("in_progress", "  \n ")).toBe(CODING_AGENT_PROMPT);
  });

  it("appends the column's name, its text, and the precedence line", () => {
    const text = "Always run pnpm check before reporting.";
    const prompt = buildSystemPrompt("in_progress", text);

    expect(prompt.startsWith(CODING_AGENT_PROMPT)).toBe(true);
    expect(prompt).toContain(`## In Progress column instructions`);
    expect(prompt).toContain(text);
    expect(prompt).toContain(
      "The In Progress column instructions take precedence where they conflict with the instructions above.",
    );
    expect(prompt.indexOf(CODING_AGENT_PROMPT)).toBe(0);
  });
});

describe("a run started from In Progress", () => {
  it("gets the saved workflow as its system prompt", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const harness = promptRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: repo(),
      runtime: harness.runtime,
      // One attempt, so the gated run ends here instead of retrying.
      retryPolicy: { maxAttempts: 1 },
    });

    const text = "Run pnpm typecheck before you report. Do not touch the lockfile.";
    const saved = await saveWorkflow(app, token, "in_progress", { prompt: text });
    expect(saved.status).toBe(200);

    const ticket = queued(db);
    const started = await transition(app, token, ticket.id, { to: "in_progress" });
    expect(started.status).toBe(200);

    await waitFor(() => harness.spawns.length > 0, "the agent never started");
    const systemPrompt = harness.spawns[0]?.options.systemPrompt ?? "";

    expect(systemPrompt.startsWith(CODING_AGENT_PROMPT)).toBe(true);
    expect(systemPrompt).toContain("## In Progress column instructions");
    expect(systemPrompt).toContain(text);
    expect(systemPrompt).toContain(
      "The In Progress column instructions take precedence where they conflict with the instructions above.",
    );

    harness.release();
    await waitForRun(db, ticket.id);
  });

  it("gets exactly CODING_AGENT_PROMPT when the column is empty", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const harness = promptRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: repo(),
      runtime: harness.runtime,
      retryPolicy: { maxAttempts: 1 },
    });

    const ticket = queued(db);
    const started = await transition(app, token, ticket.id, { to: "in_progress" });
    expect(started.status).toBe(200);

    await waitFor(() => harness.spawns.length > 0, "the agent never started");
    expect(harness.spawns[0]?.options.systemPrompt).toBe(CODING_AGENT_PROMPT);

    harness.release();
    await waitForRun(db, ticket.id);
  });
});

describe("the column header's workflow dialog", () => {
  it("gives In Progress the only workflow button", () => {
    const inProgress = COLUMNS.find((column) => column.id === "in_progress");
    expect(inProgress).toBeDefined();

    const html = renderToStaticMarkup(
      createElement(Column, {
        column: inProgress!,
        tickets: [],
        runStatuses: {},
        comments: {},
        onSelect: () => undefined,
        onNewTask: () => undefined,
        onMove: () => undefined,
        workflow: "",
        onEditWorkflow: () => undefined,
      }),
    );
    expect(html).toContain('aria-label="In Progress workflow"');
  });

  it("opens a dialog whose textarea holds the saved text", async () => {
    const { app, token } = setup();
    const text = "Keep the diff under 150 lines.";
    await saveWorkflow(app, token, "in_progress", { prompt: text });

    // A reload is a fresh GET: the dialog is rebuilt from what the board stored.
    const response = await workflows(app, token);
    const body = (await response.json()) as { workflows: Record<string, string> };

    const html = renderToStaticMarkup(
      createElement(ColumnWorkflowDialog, {
        column: "in_progress",
        label: "In Progress",
        text: body.workflows.in_progress ?? "",
        onSave: async () => undefined,
        onClose: () => undefined,
      }),
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain("<textarea");
    expect(html).toContain(text);
  });
});
