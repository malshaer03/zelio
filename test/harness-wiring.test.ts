import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { RunManager } from "../src/run/manager.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";

const dirs: string[] = [];

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "zelio-harness-wiring-"));
  dirs.push(root);
  execFileSync("git", ["-C", root, "init", "-q", "-b", "main"]);
  writeFileSync(join(root, "README.md"), "test repo\n");
  execFileSync("git", ["-C", root, "add", "."]);
  execFileSync("git", [
    "-C",
    root,
    "-c",
    "user.name=zelio",
    "-c",
    "user.email=zelio@example.invalid",
    "commit",
    "-qm",
    "init",
  ]);
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function startable(db: ZelioDb) {
  const ticket = db.createTicket({
    title: "Harness wiring",
    goal: "Run on the chosen harness",
    out_of_scope: "Other harnesses",
    acceptance: "Uses the saved defaults",
    likely_files: ["README.md"],
  });
  db.confirmTicket(ticket.id);
  db.transition(ticket.id, "queued", { profile: "developer" });
  return db.transition(ticket.id, "in_progress");
}

function runningManager(
  db: ZelioDb,
  root: string,
  defaults: () => { harness: string; model: string },
  spawn: (options: AgentSpawnOptions) => void,
) {
  const runtime: AgentRuntime = {
    spawn(_cwd, _prompt, options = {}) {
      spawn(options);
      return {
        aborted: false,
        abort() {},
        events: (async function* (): AsyncGenerator<AgentEvent> {
          yield { type: "session", id: "thr_wiring" };
          yield { type: "exit", code: 1, stderr: "done", timedOut: false };
        })(),
      };
    },
  };
  return new RunManager(
    db,
    runtime,
    () => {},
    "http://127.0.0.1:1",
    undefined,
    "gh",
    60_000,
    { maxAttempts: 1 },
    undefined,
    root,
    undefined,
    defaults,
  );
}

describe("harness wiring", () => {
  it.each(["pi", "codex", "claude"])(
    "enables native skills for a developer using its %s profile harness without board skills",
    async (harness) => {
      const root = repo();
      const db = new ZelioDb(":memory:");
      db.updateProfile("developer", { harness, model: "" });
      const card = startable(db);
      let seen: AgentSpawnOptions | undefined;
      const manager = runningManager(
        db,
        root,
        () => ({ harness: "pi", model: "" }),
        (options) => (seen = options),
      );
      manager.start(card, { path: root, branch: "main", created: false });
      await vi.waitFor(() => expect(db.latestAgentRun(card.id)?.state).not.toBe("running"), {
        timeout: 15_000,
      });
      expect(card.skills).toEqual([]);
      expect(seen).toMatchObject({ command: harness, nativeSkills: true, readOnly: false });
      db.close();
    },
  );

  it.each(["reviewer", "tester", "assistant"])(
    "keeps native skill loading disabled for a %s comment run",
    async (profile) => {
      const root = repo();
      const db = new ZelioDb(":memory:");
      const card = startable(db);
      let seen: AgentSpawnOptions | undefined;
      const manager = runningManager(
        db,
        root,
        () => ({ harness: "codex", model: "" }),
        (options) => (seen = options),
      );
      manager.start(card, { path: root, branch: "main", created: false }, 1, {
        profile,
        prompt: "Inspect this ticket",
        source: "comment",
        retry: false,
      });
      await vi.waitFor(() => expect(db.latestAgentRun(card.id)?.state).not.toBe("running"), {
        timeout: 15_000,
      });
      expect(seen?.nativeSkills).toBe(false);
      db.close();
    },
  );

  it("uses the setup harness and model when the profile leaves them empty", async () => {
    const root = repo();
    const db = new ZelioDb(":memory:");
    db.updateProfile("developer", { harness: "", model: "" });
    const card = startable(db);
    let seen: AgentSpawnOptions | undefined;
    const manager = runningManager(
      db,
      root,
      () => ({ harness: "codex", model: "gpt-6-astra" }),
      (options) => (seen = options),
    );
    manager.start(card, { path: root, branch: "main", created: false });
    await vi.waitFor(() => expect(db.latestAgentRun(card.id)?.state).not.toBe("running"), {
      timeout: 15_000,
    });
    expect(seen).toMatchObject({ command: "codex", model: "gpt-6-astra", readOnly: false });
    expect(db.latestAgentRun(card.id)?.session_id).toBe("thr_wiring");
    db.close();
  });

  it("does not send a setup model to a profile using another harness", async () => {
    const root = repo();
    const db = new ZelioDb(":memory:");
    db.updateProfile("developer", { harness: "pi", model: "" });
    const card = startable(db);
    let seen: AgentSpawnOptions | undefined;
    const manager = runningManager(
      db,
      root,
      () => ({ harness: "codex", model: "gpt-6-astra" }),
      (options) => (seen = options),
    );
    manager.start(card, { path: root, branch: "main", created: false });
    await vi.waitFor(() => expect(db.latestAgentRun(card.id)?.state).not.toBe("running"), {
      timeout: 15_000,
    });
    expect(seen?.command).toBe("pi");
    expect(seen?.model).toBeUndefined();
    db.close();
  });

  it("keeps a model on an empty harness empty across a reopen", () => {
    // An empty harness means "follow the machine setup". Reopening the database
    // must not pin it to pi, or a model chosen for Codex would be sent to pi.
    const file = join(tmpdir(), `zelio-profiles-${Date.now()}-${Math.random()}.db`);
    const first = new ZelioDb(file);
    first.updateProfile("developer", { model: "claude-sonnet", harness: "" });
    first.close();
    const second = new ZelioDb(file);
    expect(second.getProfile("developer")).toMatchObject({ model: "claude-sonnet", harness: "" });
    second.close();
    rmSync(file, { force: true });
  });
});
