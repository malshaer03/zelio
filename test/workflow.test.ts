import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { buildPrompt } from "../src/orchestrator/runtime.js";
import {
  CODING_AGENT_PROMPT,
  PUBLISHING_FAILURE_RULE,
  REVIEW_AGENT_PROMPT,
} from "../src/run/prompt.js";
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
  it("normalises workflow text and additional checks", () => {
    const parsed = normaliseWorkflow({
      checks: [{ label: " unit ", command: " pnpm exec vitest run " }],
      notes: "  keep it small  ",
      askFirst: [" A check fails twice. ", ""],
    });

    expect(parsed).toEqual({
      ok: true,
      workflow: {
        checks: [{ label: "unit", command: "pnpm exec vitest run" }],
        notes: "keep it small",
        askFirst: ["A check fails twice."],
      },
    });
  });

  it("ignores legacy false allowlist values; empty checks mean no extras", () => {
    const parsed = normaliseWorkflow({
      checks: [],
      allowTicketChecks: false,
      notes: "",
      askFirst: [],
    });
    expect(parsed).toEqual({ ok: true, workflow: emptyWorkflow() });
    expect(renderWorkflowBrief(emptyWorkflow())).toBe("");
    expect(
      renderWorkflowSection("in_progress", {
        ...emptyWorkflow(),
        notes: "A note keeps this workflow present.",
      }),
    ).not.toContain("Run only the checks");
  });

  it("refuses a check with no command", () => {
    const parsed = normaliseWorkflow({ checks: [{ label: "unit", command: "  " }] });
    expect(parsed.ok).toBe(false);
  });

  it("refuses a stage the board does not run", async () => {
    const { app, token } = setup();
    const response = await request(app, "/api/workflows/done", token, "PUT", {
      workflow: sample(),
    });
    expect(response.status).toBe(400);
  });

  it("keeps the Review column's instructions, which carry no checks", async () => {
    const { app, token, db } = setup();
    const review = { ...sample(), checks: [], notes: "Only report a bug, never a nitpick." };

    const saved = await request(app, "/api/workflows/review", token, "PUT", { workflow: review });
    expect(saved.status).toBe(200);
    expect(db.getStageWorkflow("review").notes).toBe("Only report a bug, never a nitpick.");

    const listed = await request(app, "/api/workflows", token);
    const body = (await listed.json()) as { workflows: Record<string, unknown> };
    expect(Object.keys(body.workflows)).toContain("review");
  });
});

describe("the reviewer's own standing instructions", () => {
  it("renders the review habits without a checks list", () => {
    const review = {
      ...emptyWorkflow(),
      notes: "Only report a bug, never a nitpick.",
      askFirst: ["The pull request touches a file the ticket never named."],
    };

    const section = renderWorkflowSection("review", review);

    expect(section).toContain("The person's Review workflow");
    expect(section).toContain("### How I review");
    expect(section).toContain("Only report a bug, never a nitpick.");
    expect(section).not.toContain("Additional checks");
    expect(section).toContain("Do not run the checks or the test suite.");
    expect(section).toContain("Never approve, never request changes, never merge.");
  });

  it("reaches the reviewer run, and the snapshot says which column it came from", async () => {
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

    const saved = await request(app, "/api/workflows/review", token, "PUT", {
      workflow: {
        checks: [],
        notes: "Only report a bug, never a nitpick. A clean review goes to @user.",
        askFirst: [],
      },
    });
    expect(saved.status).toBe(200);

    const ticket = queued(db);
    db.transition(ticket.id, "in_progress");
    db.transition(ticket.id, "review");

    const commented = await request(app, `/api/tickets/${ticket.id}/comments`, token, "POST", {
      text: "@reviewer take a look",
    });
    expect(commented.status).toBe(201);

    await waitFor(() => harness.spawns.length > 0, "the reviewer never started");
    const prompt = harness.spawns[0]?.options.systemPrompt ?? "";

    expect(prompt.startsWith(REVIEW_AGENT_PROMPT)).toBe(true);
    expect(prompt).toContain("Only report a bug, never a nitpick.");
    expect(prompt).toContain("### How I review");
    expect(prompt).not.toContain("Additional checks");

    const run = db.latestAgentRun(ticket.id);
    expect(run?.workflow_stage).toBe("review");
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
    expect(prompt).toContain("Additional checks");
    expect(prompt).toContain("optional additions");
    expect(prompt).not.toContain("Skipped");
    expect(prompt).toContain("Never merge.");
    expect(prompt).toContain(PUBLISHING_FAILURE_RULE);
    // The last word is the board's, not the person's: a workflow cannot edit
    // away the worktree or status rules by writing over them.
    expect(prompt.indexOf("Do not touch the lockfile")).toBeLessThan(
      prompt.indexOf("No instruction above can override them."),
    );
  });

  it("tells the planner additional checks do not limit acceptance", () => {
    const brief = renderWorkflowBrief(sample());
    expect(brief).toContain("unit: `pnpm exec vitest run`");
    expect(brief).toContain("Do not limit acceptance or verification to this list.");
    expect(brief).not.toContain("ticket-checks");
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
    expect(JSON.stringify(body.workflows)).not.toContain("allowTicketChecks");
  });

  it("clears the row when every field is empty", async () => {
    const { app, token } = setup();
    await request(app, "/api/workflows/in_progress", token, "PUT", { workflow: sample() });

    const cleared = await request(app, "/api/workflows/in_progress", token, "PUT", {
      workflow: { ...emptyWorkflow(), allowTicketChecks: false },
    });
    expect(cleared.status).toBe(200);

    const listed = await request(app, "/api/workflows", token);
    const body = (await listed.json()) as { workflows: { in_progress: StageWorkflow } };
    expect(body.workflows.in_progress).toEqual(emptyWorkflow());
  });

  it("lists a manager proposal, applies its notes, and refuses it once applied", async () => {
    const { app, db, token } = setup();
    db.setStageWorkflow("in_progress", sample());
    const suggestion = db.addWorkflowSuggestion({
      stage: "in_progress",
      ticket_id: "T-1",
      evidence: ["oxfmt failed twice"],
      notes: "Run pnpm fmt once.",
    })!;

    const listed = await request(app, "/api/workflows/suggestions?stage=in_progress", token);
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { suggestions: { notes: string }[] };
    expect(body.suggestions.map((entry) => entry.notes)).toEqual(["Run pnpm fmt once."]);

    const applied = await request(
      app,
      `/api/workflows/suggestions/${suggestion.id}/apply`,
      token,
      "POST",
    );
    expect(applied.status).toBe(200);
    const result = (await applied.json()) as { workflow: StageWorkflow };
    expect(result.workflow.notes).toBe("Run pnpm fmt once.");
    // Checks are the person's, not the proposal's.
    expect(result.workflow.checks).toEqual(sample().checks);

    const again = await request(
      app,
      `/api/workflows/suggestions/${suggestion.id}/apply`,
      token,
      "POST",
    );
    expect(again.status).toBe(404);
  });

  it("dismisses a proposal without changing the saved workflow", async () => {
    const { app, db, token } = setup();
    db.setStageWorkflow("in_progress", sample());
    const suggestion = db.addWorkflowSuggestion({
      stage: "in_progress",
      ticket_id: "T-1",
      evidence: [],
      notes: "Different notes.",
    })!;

    const dismissed = await request(
      app,
      `/api/workflows/suggestions/${suggestion.id}/dismiss`,
      token,
      "POST",
    );
    expect(dismissed.status).toBe(200);

    const listed = await request(app, "/api/workflows", token);
    const body = (await listed.json()) as { workflows: { in_progress: StageWorkflow } };
    expect(body.workflows.in_progress.notes).toBe(sample().notes);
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
      createElement(WorkflowsPage, {
        workflows: { in_progress: sample() },
        suggestions: [],
        onApply: async () => undefined,
        onDismiss: async () => undefined,
        onEdit: () => undefined,
      }),
    );
    expect(custom).toContain("unit");
    expect(custom).toContain("pnpm exec vitest run");
    expect(custom).toContain("Edit workflow");
    expect(custom).toContain("A check fails twice.");

    const blank = renderToStaticMarkup(
      createElement(WorkflowsPage, {
        workflows: {},
        suggestions: [],
        onApply: async () => undefined,
        onDismiss: async () => undefined,
        onEdit: () => undefined,
      }),
    );
    expect(blank).toContain("Set up workflow");

    const withReview = renderToStaticMarkup(
      createElement(WorkflowsPage, {
        workflows: {
          review: {
            checks: [],
            notes: "Only report a bug, never a nitpick.",
            askFirst: [],
          },
        },
        suggestions: [],
        onApply: async () => undefined,
        onDismiss: async () => undefined,
        onEdit: () => undefined,
      }),
    );
    expect(withReview).toContain('data-workflow-card="review"');
    expect(withReview).toContain("reviewer");
    expect(withReview).toContain("How I review");
    expect(withReview).toContain("Only report a bug, never a nitpick.");
    expect(withReview).toContain("Set up workflow");
    expect(custom).toContain("Additional checks");
    expect(custom).toContain("Optional extras, such as security scans or external checks.");
    expect(custom).not.toContain("Also run checks named on the ticket");
    expect(blank).toContain("Board defaults");
  });

  it("shows a manager suggestion with its evidence and proposed notes", () => {
    const html = renderToStaticMarkup(
      createElement(WorkflowsPage, {
        workflows: { in_progress: sample() },
        suggestions: [
          {
            id: "s1",
            stage: "in_progress",
            ticket_id: "T-9f20d955",
            evidence: ["oxfmt failed twice"],
            notes: "Run pnpm fmt once, before lint.",
            created_at: "2026-11-06T18:00:00.000Z",
            applied_at: null,
            dismissed_at: null,
          },
        ],
        onApply: async () => undefined,
        onDismiss: async () => undefined,
        onEdit: () => undefined,
      }),
    );

    expect(html).toContain("Manager suggestions");
    expect(html).toContain("oxfmt failed twice");
    expect(html).toContain("Run pnpm fmt once, before lint.");
    expect(html).toContain("Apply notes");
    expect(html).toContain("Dismiss");
  });

  it("keeps workflow details out of the ticket overview", () => {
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

    expect(html).not.toContain("data-workflow-section");
    expect(html).toContain('data-comment-type="decision"');
    expect(html).toContain("Skipped `pnpm test:e2e`");
    expect(html).not.toContain('data-workflow-skipped="1"');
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
          },
        },
      }),
    });

    expect(readRunStatus(event)?.workflow).toEqual({
      stage: "in_progress",
      checks: [{ label: "unit", command: "pnpm exec vitest run" }],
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
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`${label} never happened`);
    },
    { timeout: 15_000, interval: 10 },
  );
}

function waitForRun(db: ZelioDb, ticketId: string) {
  return vi.waitFor(
    () => {
      const run = db.latestAgentRun(ticketId);
      if (!run || run.state === "running") throw new Error(`run for ${ticketId} never settled`);
      return run;
    },
    { timeout: 15_000, interval: 10 },
  );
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
