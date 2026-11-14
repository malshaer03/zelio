import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { RunManager } from "../src/run/manager.js";
import type { RetroInput, RetroResult } from "../src/run/retro.js";
import type { AgentEvent, AgentRuntime, RunStatus } from "../src/run/types.js";
import { ensureWorktree } from "../src/run/worktree.js";

const made: string[] = [];

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-retro-"));
  made.push(dir);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "zelio",
        GIT_AUTHOR_EMAIL: "zelio@example.invalid",
        GIT_COMMITTER_NAME: "zelio",
        GIT_COMMITTER_EMAIL: "zelio@example.invalid",
      },
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A run that touches the same formatter three times and fails each time. */
function wasteful(): AgentRuntime {
  return {
    spawn() {
      return {
        aborted: false,
        abort() {},
        events: (async function* (): AsyncGenerator<AgentEvent> {
          for (let index = 0; index < 3; index += 1) {
            yield {
              type: "tool_start",
              tool: "bash",
              args: { command: "pnpm exec oxfmt --check" },
              label: "Running oxfmt",
            };
            yield { type: "tool_end", tool: "bash", isError: true };
          }
          yield { type: "settled" };
        })(),
      };
    },
  };
}

/** A run that did one thing and stopped. No signal, no manager call. */
function clean(): AgentRuntime {
  return {
    spawn() {
      return {
        aborted: false,
        abort() {},
        events: (async function* (): AsyncGenerator<AgentEvent> {
          yield {
            type: "tool_start",
            tool: "bash",
            args: { command: "pnpm test:changed" },
            label: "Running tests",
          };
          yield { type: "tool_end", tool: "bash", isError: false };
          yield { type: "settled" };
        })(),
      };
    },
  };
}

async function startable(db: ZelioDb, root: string) {
  const created = db.createTicket({
    title: "Dark theme",
    goal: "A dark board",
    out_of_scope: "System theme",
    acceptance: "Dark persists",
    likely_files: ["src/web/styles.css"],
  });
  db.confirmTicket(created.id);
  db.transition(created.id, "queued", { profile: "developer" });
  const worktree = await ensureWorktree(root, created.id);
  return { card: db.transition(created.id, "in_progress"), worktree };
}

function manager(
  db: ZelioDb,
  runtime: AgentRuntime,
  root: string,
  retro: (input: RetroInput) => Promise<RetroResult | null>,
  onStatus: (status: RunStatus) => void = () => {},
): RunManager {
  return new RunManager(
    db,
    runtime,
    onStatus,
    "http://127.0.0.1:1",
    undefined,
    "gh",
    60_000,
    { maxAttempts: 1 },
    undefined,
    root,
    retro,
  );
}

function finishedStatus(): { promise: Promise<RunStatus>; publish: (status: RunStatus) => void } {
  let resolve: ((status: RunStatus) => void) | null = null;
  const promise = new Promise<RunStatus>((done) => {
    resolve = done;
  });
  return {
    promise,
    publish: (status) => {
      if (status.phase !== "running") resolve?.(status);
    },
  };
}

describe("the manager pass after a run", () => {
  it("posts its notes on the ticket the run belongs to", async () => {
    const root = repo();
    const db = new ZelioDb(":memory:");
    const { card, worktree } = await startable(db, root);
    const calls: RetroInput[] = [];
    const retro = vi.fn(async (input: RetroInput) => {
      calls.push(input);
      return { notes: "Run pnpm fmt once, before lint.", evidence: ["oxfmt failed 3 times"] };
    });
    const finished = finishedStatus();
    const runs = manager(db, wasteful(), root, retro, finished.publish);

    runs.start(card, worktree);
    await finished.promise;
    await vi.waitFor(() => expect(calls.length).toBe(1), { timeout: 15_000 });
    await vi.waitFor(
      () => expect(db.listComments(card.id).some((c) => c.author === "manager")).toBe(true),
      { timeout: 15_000 },
    );

    expect(calls[0]?.signals).toContain("3 commands failed");
    const comment = db.listComments(card.id).find((c) => c.author === "manager")!;
    expect(comment.type).toBe("system");
    expect(comment.run_id).toBe(db.latestAgentRun(card.id)?.id);
    expect(comment.text).toBe(
      [
        "Manager notes on this run",
        "",
        "In Progress notes that would have avoided the waste:",
        "",
        "Run pnpm fmt once, before lint.",
        "",
        "Why:",
        "- oxfmt failed 3 times",
      ].join("\n"),
    );
    // The waste came from the repo's own commands, so the ticket offers the
    // template fix prompt; nothing points at the Workflows page.
    expect(Object.keys(comment.actions ?? {})).toEqual(["fixPrompt"]);
    expect(comment.actions?.fixPrompt).toContain("format check failed 3 times");
    // The notes are only advice; the workflow is the person's.
    expect(db.getStageWorkflow("in_progress").notes).not.toContain("pnpm fmt once");
  });

  it("does not call the manager for a clean run", async () => {
    const root = repo();
    const db = new ZelioDb(":memory:");
    const { card, worktree } = await startable(db, root);
    const retro = vi.fn(async () => ({ notes: "Should not happen.", evidence: [] }));
    const finished = finishedStatus();
    const runs = manager(db, clean(), root, retro, finished.publish);

    runs.start(card, worktree);
    await finished.promise;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(retro).not.toHaveBeenCalled();
    expect(db.listComments(card.id).some((c) => c.author === "manager")).toBe(false);
  });
});

const GUARD_REFUSAL =
  "zelio: `cat` is blocked in the developer bash tool. Use the read tool for a file body.";

/** Reads one file three times with no edit, then a shell reader the guard refuses. */
function rereadingAndRefused(): AgentRuntime {
  return {
    spawn() {
      return {
        aborted: false,
        abort() {},
        events: (async function* (): AsyncGenerator<AgentEvent> {
          for (let index = 0; index < 3; index += 1) {
            yield {
              type: "tool_start",
              tool: "read",
              args: { path: "src/a.ts" },
              label: "Reading src/a.ts",
            };
            yield { type: "tool_end", tool: "read", isError: false };
          }
          yield {
            type: "tool_start",
            tool: "bash",
            args: { command: "cat src/a.ts" },
            label: "Running cat",
          };
          yield { type: "tool_output", tool: "bash", text: GUARD_REFUSAL };
          yield { type: "tool_end", tool: "bash", isError: true };
          yield { type: "settled" };
        })(),
      };
    },
  };
}

describe("the manager comment's actions", () => {
  it("offers a fix prompt and an issue, on every ticket whose run showed waste", async () => {
    const root = repo();
    const db = new ZelioDb(":memory:");
    const retro = vi.fn(async (_input: RetroInput) => ({
      notes: "Read each file once and use the read tool.",
      evidence: ["read src/a.ts 3 times"],
      fixPrompt: "Add to AGENTS.md: read each file once and use the read tool.",
      issue: { title: "Guard blocks cat", body: "1 shell read blocked by the guard" },
    }));
    let publish: (status: RunStatus) => void = () => {};
    const runs = manager(db, rereadingAndRefused(), root, retro, (status) => publish(status));

    const first = await startable(db, root);
    const firstDone = finishedStatus();
    publish = firstDone.publish;
    runs.start(first.card, first.worktree);
    await firstDone.promise;
    await vi.waitFor(
      () => expect(db.listComments(first.card.id).some((c) => c.author === "manager")).toBe(true),
      { timeout: 15_000 },
    );

    const input = retro.mock.calls[0]?.[0];
    expect(input?.signalCauses).toMatchObject({
      "read src/a.ts 3 times with no edit in between": "repo-instructions",
      "1 shell reads blocked by the guard (cat)": "repo-instructions",
    });

    const comment = db.listComments(first.card.id).find((c) => c.author === "manager");
    expect(comment?.actions).toEqual({
      fixPrompt: "Add to AGENTS.md: read each file once and use the read tool.",
      issue: { title: "Guard blocks cat", body: "1 shell read blocked by the guard" },
    });

    // The notes belong to the ticket, so the same notes on another ticket are
    // that ticket's own comment, not a duplicate of a queued one.
    const second = await startable(db, root);
    const secondDone = finishedStatus();
    publish = secondDone.publish;
    runs.start(second.card, second.worktree);
    await secondDone.promise;
    await vi.waitFor(
      () => expect(db.listComments(second.card.id).some((c) => c.author === "manager")).toBe(true),
      { timeout: 15_000 },
    );
    expect(db.listComments(first.card.id).filter((c) => c.author === "manager")).toHaveLength(1);
  });
});
