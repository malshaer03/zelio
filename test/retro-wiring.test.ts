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
  it("proposes notes when the run shows a loop, and stores them for a person", async () => {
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
    await vi.waitFor(() => expect(db.listWorkflowSuggestions("in_progress")).toHaveLength(1), {
      timeout: 15_000,
    });

    expect(calls[0]?.signals).toContain("3 commands failed");
    const [suggestion] = db.listWorkflowSuggestions("in_progress");
    expect(suggestion?.ticket_id).toBe(card.id);
    expect(suggestion?.notes).toBe("Run pnpm fmt once, before lint.");
    expect(suggestion?.evidence).toEqual(["oxfmt failed 3 times"]);

    // The person meets it in the ticket's own timeline too, not only in config.
    await vi.waitFor(
      () =>
        expect(
          db
            .listComments(card.id)
            .some(
              (comment) => comment.author === "manager" && comment.text.includes("pnpm fmt once"),
            ),
        ).toBe(true),
      { timeout: 15_000 },
    );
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
    expect(db.listWorkflowSuggestions("in_progress")).toHaveLength(0);
  });
});
