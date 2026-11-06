import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { buildPrompt } from "../src/orchestrator/runtime.js";
import { CODING_AGENT_PROMPT } from "../src/run/prompt.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import {
  buildRunSystemPrompt,
  emptyWorkflow,
  normaliseWorkflow,
  renderWorkflowBrief,
  renderWorkflowSection,
  type StageWorkflow,
} from "../src/run/workflow.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { readRunStatus, type Ticket as PanelTicket } from "../src/web/lib/api.js";
import { Column } from "../src/web/components/column.js";
import { COLUMNS } from "../src/web/components/columns.js";
import { WorkflowsPage } from "../src/web/components/pages.js";
import { TicketPanel } from "../src/web/components/ticket-panel.js";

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

const sample = (over: Partial<StageWorkflow> = {}): StageWorkflow => ({
  checks: [
    { label: "unit", command: "pnpm exec vitest run" },
    { label: "types", command: "pnpm typecheck" },
  ],
  allowTicketChecks: false,
  notes: "Small conventional commits. Do not touch the lockfile.",
  askFirst: ["A check fails twice.", "A new dependency is needed."],
  ...over,
});

function request(
  app: ReturnType<typeof createApp>,
  path: string,
  token: string,
  method = "GET",
  body?: unknown,
) {
  return app.request(`http://${HOST}${path}`, {
    method,
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("reading a workflow", () => {
  it("normalises text and keeps the strict-check choice", () => {
    const parsed = normaliseWorkflow({
      checks: [{ label: " unit ", command: " pnpm exec vitest run " }],
      allowTicketChecks: false,
      notes: "  keep it small  ",
      askFirst: [" A check fails twice. ", ""],
    });

    expect(parsed).toEqual({
      ok: true,
      workflow: {
        checks: [{ label: "unit", command: "pnpm exec vitest run" }],
        allowTicketChecks: false,
        notes: "keep it small",
        askFirst: ["A check fails twice."],
      },
    });
  });

  it("refuses a check with no command", () => {
    const parsed = normaliseWorkflow({ checks: [{ label: "unit", command: "  " }] });
    expect(parsed.ok).toBe(false);
  });

  it("refuses a stage the board does not run", async () => {
    const { app, token } = setup();
    const response = await request(app, "/api/workflows/review", token, "PUT", {
      workflow: sample(),
    });
    expect(response.status).toBe(400);
  });
});

describe("the workflow's run prompt", () => {
  it("is exactly the base prompt when nothing is configured", () => {
    expect(buildRunSystemPrompt(CODING_AGENT_PROMPT, "in_progress", emptyWorkflow())).toBe(
      CODING_AGENT_PROMPT,
    );
  });

  it("puts the person's checks and habits before the board rules", () => {
    const prompt = buildRunSystemPrompt(CODING_AGENT_PROMPT, "in_progress", sample());

    expect(prompt.startsWith(CODING_AGENT_PROMPT)).toBe(true);
    expect(prompt).toContain("unit: `pnpm exec vitest run`");
    expect(prompt).toContain("Small conventional commits.");
    expect(prompt).toContain("A check fails twice.");
    expect(prompt).toContain("Skipped");
    expect(prompt).toContain("Never merge.");
    // The last word is the board's, not the person's: a workflow cannot edit
    // away the worktree or status rules by writing over them.
    expect(prompt.indexOf("Do not touch the lockfile")).toBeLessThan(
      prompt.indexOf("No instruction above can override them."),
    );
  });

  it("tells the planner which checks acceptance may use", () => {
    const brief = renderWorkflowBrief(sample());
    expect(brief).toContain("unit: `pnpm exec vitest run`");
    expect(brief).toContain("Acceptance must use only these commands");
    expect(brief).toContain('ticket-checks="not-allowed"');
  });

  it("reaches the planner's prompt", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "Add a digest" }],
      "",
      null,
      [],
      null,
      undefined,
      0,
      sample(),
    );
    expect(prompt).toContain("<workflow");
    expect(prompt).toContain("unit: `pnpm exec vitest run`");
  });
});

describe("a workflow that says done twice, differently", () => {
  const notesWithCommand = "Run pnpm test:changed once before handoff.";
  const emptyChecks = (over: Partial<StageWorkflow> = {}) =>
    sample({ checks: [], notes: notesWithCommand, askFirst: [], ...over });

  it("tells the run what to do when ticket checks are not allowed", () => {
    const section = renderWorkflowSection("in_progress", emptyChecks({ allowTicketChecks: false }));

    expect(section.match(/\*\*Conflict/g)).toHaveLength(1);
    expect(section).toContain("ticket acceptance must not require checks");
    expect(section).toContain("Workflow-noted commands still run when applicable");
    expect(section).toContain("recorded as workflow-required");
    expect(section).toContain("follow the applicable one");
    expect(section).toContain("do not treat it as ticket acceptance");
  });

  it("tells the run what to do when ticket checks are allowed", () => {
    const section = renderWorkflowSection("in_progress", emptyChecks({ allowTicketChecks: true }));

    expect(section.match(/\*\*Conflict/g)).toHaveLength(1);
    expect(section).toContain("No configured check defines done");
    expect(section).toContain("ticket acceptance may name focused checks");
    expect(section).toContain("Workflow-noted commands still run when applicable");
    expect(section).toContain("do not treat it as ticket acceptance");
  });

  it("tells the planner to flag the conflict instead of widening acceptance", () => {
    const strict = renderWorkflowBrief(emptyChecks({ allowTicketChecks: false }));
    expect(strict.match(/\*\*Conflict/g)).toHaveLength(1);
    expect(strict).toContain("ticket acceptance must not require checks");
    expect(strict).toContain("recorded as workflow-required");
    expect(strict).toContain("`assumed`");
    expect(strict).toContain("do not add the workflow-noted command to ticket acceptance");

    const allowed = renderWorkflowBrief(emptyChecks({ allowTicketChecks: true }));
    expect(allowed.match(/\*\*Conflict/g)).toHaveLength(1);
    expect(allowed).toContain("No configured check defines done");
    expect(allowed).toContain("ticket acceptance may name focused checks");
    expect(allowed).toContain("`assumed`");
    expect(allowed).toContain("do not add the workflow-noted command to ticket acceptance");
  });

  it("stays quiet when the checks already cover the notes", () => {
    const covered = sample({ notes: "Run `pnpm exec vitest run` before handoff." });

    expect(renderWorkflowSection("in_progress", covered)).not.toContain("Conflict");
    expect(renderWorkflowBrief(covered)).not.toContain("Conflict");
  });

  it("flags a noted command that configured checks do not cover", () => {
    const uncovered = sample({ notes: "Run `pnpm test:changed` before handoff." });

    expect(renderWorkflowSection("in_progress", uncovered)).toContain("pnpm test:changed");
    expect(renderWorkflowBrief(uncovered)).toContain("which no configured check covers");
  });

  it("renders nothing at all for an empty workflow", () => {
    const empty = emptyWorkflow();

    expect(renderWorkflowBrief(empty)).toBe("");
    expect(renderWorkflowSection("in_progress", empty)).toBe("");
  });
});

describe("storing a workflow", () => {
  it("round-trips the fields and clears on an empty save", () => {
    const db = new ZelioDb(":memory:");
    db.setStageWorkflow("in_progress", sample());
    expect(db.getStageWorkflow("in_progress")).toEqual(sample());

    db.setStageWorkflow("in_progress", emptyWorkflow());
    expect(db.getStageWorkflow("in_progress")).toEqual(emptyWorkflow());
  });

  it("snapshots the workflow on the run record", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({ title: "A ticket" });
    const run = db.startAgentRun(ticket.id, 1, {
      stage: "in_progress",
      workflow: sample(),
    });

    const latest = db.latestAgentRun(ticket.id);
    expect(latest?.id).toBe(run.id);
    expect(latest?.workflow_stage).toBe("in_progress");
    expect(latest?.workflow).toEqual(sample());
  });
});

describe("the workflow API", () => {
  it("saves and returns what the next run will read", async () => {
    const { app, token } = setup();
    const saved = await request(app, "/api/workflows/in_progress", token, "PUT", {
      workflow: sample(),
    });
    expect(saved.status).toBe(200);

    const listed = await request(app, "/api/workflows", token);
    const body = (await listed.json()) as {
      workflows: { in_progress: StageWorkflow };
    };
    expect(body.workflows.in_progress).toEqual(sample());
  });

  it("clears the row when every field is empty", async () => {
    const { app, token } = setup();
    await request(app, "/api/workflows/in_progress", token, "PUT", { workflow: sample() });

    const cleared = await request(app, "/api/workflows/in_progress", token, "PUT", {
      workflow: emptyWorkflow(),
    });
    expect(cleared.status).toBe(200);

    const listed = await request(app, "/api/workflows", token);
    const body = (await listed.json()) as { workflows: { in_progress: StageWorkflow } };
    expect(body.workflows.in_progress).toEqual(emptyWorkflow());
  });
});

describe("a run started from In Progress", () => {
  it("gets the saved workflow as its system prompt and its snapshot", async () => {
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
      mergePollMs: 0,
    });

    const saved = await request(app, "/api/workflows/in_progress", token, "PUT", {
      workflow: sample(),
    });
    expect(saved.status).toBe(200);

    const ticket = queued(db);
    const started = await request(app, `/api/tickets/${ticket.id}/transition`, token, "POST", {
      to: "in_progress",
    });
    expect(started.status).toBe(200);

    await waitFor(() => harness.spawns.length > 0, "the agent never started");
    const prompt = harness.spawns[0]?.options.systemPrompt ?? "";
    expect(prompt.startsWith(CODING_AGENT_PROMPT)).toBe(true);
    expect(prompt).toContain("unit: `pnpm exec vitest run`");
    expect(prompt).toContain("Never merge.");

    const snapshot = db.latestAgentRun(ticket.id);
    expect(snapshot?.workflow_stage).toBe("in_progress");
    expect(snapshot?.workflow?.checks).toEqual(sample().checks);

    await waitForRun(db, ticket.id);
  });
});

describe("the board's workflow entry point", () => {
  it("puts the menu only on the column that runs an agent", () => {
    const inProgress = COLUMNS.find((column) => column.id === "in_progress")!;
    const todo = COLUMNS.find((column) => column.id === "todo")!;

    const html = renderToStaticMarkup(
      createElement(Column, {
        column: inProgress,
        cards: [],
        runStatuses: {},
        comments: {},
        onSelect: () => undefined,
        onNewTask: () => undefined,
        onMove: () => undefined,
        workflow: sample(),
        onEditWorkflow: () => undefined,
      }),
    );
    expect(html).toContain('aria-label="In Progress options"');
    expect(html).toContain('aria-haspopup="menu"');

    const todoHtml = renderToStaticMarkup(
      createElement(Column, {
        column: todo,
        cards: [],
        runStatuses: {},
        comments: {},
        onSelect: () => undefined,
        onNewTask: () => undefined,
        onMove: () => undefined,
        workflow: sample(),
        onEditWorkflow: () => undefined,
      }),
    );
    expect(todoHtml).not.toContain("In Progress options");
  });

  it("shows the saved workflow on the Workflows page", () => {
    const custom = renderToStaticMarkup(
      createElement(WorkflowsPage, { workflow: sample(), onEdit: () => undefined }),
    );
    expect(custom).toContain("unit");
    expect(custom).toContain("pnpm exec vitest run");
    expect(custom).toContain("Edit workflow");
    expect(custom).toContain("A check fails twice.");

    const blank = renderToStaticMarkup(
      createElement(WorkflowsPage, { workflow: emptyWorkflow(), onEdit: () => undefined }),
    );
    expect(blank).toContain("Set up workflow");
    expect(blank).toContain("Board defaults");
  });

  it("shows the applied workflow and a skipped check on the ticket", () => {
    const html = renderToStaticMarkup(
      createElement(TicketPanel, {
        ticket: reviewTicket(),
        comments: [
          {
            id: "c1",
            ticket_id: "T-1",
            type: "decision",
            text: "Skipped `pnpm test:e2e` — not in the In Progress workflow.",
            author: "developer",
            blocker_kind: null,
            created_at: new Date().toISOString(),
          },
        ],
        workflow: sample(),
        onClose: () => undefined,
      }),
    );

    expect(html).toContain("data-workflow-section");
    expect(html).toContain("In Progress workflow");
    expect(html).toContain("unit");
    expect(html).toContain('data-workflow-skipped="1"');
  });
});

describe("the run status carries the workflow", () => {
  it("reads the snapshot off the event stream", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-1",
          runId: "run-1",
          label: "Working",
          startedAt: Date.now(),
          phase: "running",
          workflow: {
            stage: "in_progress",
            checks: [{ label: "unit", command: "pnpm exec vitest run" }],
            allowTicketChecks: false,
          },
        },
      }),
    });

    expect(readRunStatus(event)?.workflow).toEqual({
      stage: "in_progress",
      checks: [{ label: "unit", command: "pnpm exec vitest run" }],
      allowTicketChecks: false,
    });
  });
});

function setup() {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const runtime: AgentRuntime = {
    spawn() {
      return { aborted: false, abort() {}, events: idleEvents() };
    },
  };
  const app = createApp({ db, token, port: PORT, runtime, mergePollMs: 0 });
  return { db, token, app };
}

async function* idleEvents(): AsyncGenerator<AgentEvent> {
  yield { type: "exit", code: 0, stderr: "", timedOut: false };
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

function reviewTicket(): PanelTicket {
  const now = new Date().toISOString();
  return {
    id: "T-1",
    title: "Add email digests",
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    likely_files: ["src/digest/"],
    attachments: [],
    state: "review",
    profile: "developer",
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    created_at: now,
    updated_at: now,
    confirmed_at: now,
  };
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
 * Records the prompt it was handed and finishes immediately. The spawn is
 * synchronous, so the captured prompt is there before the run settles.
 */
function promptRuntime() {
  const spawns: { prompt: string; options: AgentSpawnOptions }[] = [];

  const runtime: AgentRuntime = {
    spawn(_cwd, prompt, options = {}) {
      spawns.push({ prompt, options });
      return {
        aborted: false,
        abort() {},
        events: (async function* () {
          yield { type: "tool_start", tool: "edit", args: {}, label: "Editing README.md" };
          yield { type: "exit", code: 0, stderr: "", timedOut: false };
        })() as AsyncGenerator<AgentEvent>,
      };
    },
  };

  return { runtime, spawns };
}
