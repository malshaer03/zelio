import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import {
  developerCheckPassed,
  MAX_TURN_CONTINUATIONS,
  MAX_VERIFY_ROUNDS,
  REPEAT_NUDGE,
} from "../src/run/manager.js";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import type { AgentEvent, AgentRun, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7497;
const HOST = `127.0.0.1:${PORT}`;
const fixture = join(process.cwd(), "test/fixtures/continuation-harness.mjs");
const made: string[] = [];
const runs: AgentRun[] = [];
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

type Write = { prompt: number; path: string; content?: string };

afterEach(() => {
  for (const run of runs.splice(0)) run.abort();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(
  options: {
    mode?: string;
    writes?: Write[];
    verify?: { label: string; command: string }[];
    selfVerification?: "pass" | "fail" | "none" | "piped-pass" | "piped-fail";
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "zelio-run-gate-"));
  made.push(root);
  const inRoot = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  inRoot("init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "a repository\n");
  inRoot("add", "README.md");
  inRoot("commit", "-qm", "init");
  // A local bare remote so the ticket branch can be pushed for real.
  const originRoot = mkdtempSync(join(tmpdir(), "zelio-gate-origin-"));
  made.push(originRoot);
  const origin = join(originRoot, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  inRoot("remote", "add", "origin", origin);
  inRoot("push", "-q", "-u", "origin", "main");
  // A fake gh that always prints the pull request URL.
  const ghDir = mkdtempSync(join(tmpdir(), "zelio-gate-gh-"));
  made.push(ghDir);
  const gh = join(ghDir, "gh");
  writeFileSync(gh, "#!/bin/sh\necho https://github.com/o/r/pull/9\n");
  chmodSync(gh, 0o755);

  const capture = join(root, "prompts.jsonl");
  const spawns: AgentSpawnOptions[] = [];
  const events: AgentEvent[] = [];
  const pi = new PiRpcRuntime({ command: fixture, timeoutMs: 15_000 });
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, spawnOptions = {}) {
      spawns.push(spawnOptions);
      const run = pi.spawn(cwd, prompt, {
        ...spawnOptions,
        env: {
          ...spawnOptions.env,
          PI_CONTINUATION_MODE: options.mode ?? "repeat",
          PI_CONTINUATION_CAPTURE: capture,
          PI_GATE_WRITES: JSON.stringify(options.writes ?? []),
          PI_GATE_VERIFY_COMMAND: options.verify?.[0]?.command ?? "pnpm check",
          PI_GATE_SELF_VERIFY: options.selfVerification ?? "pass",
        },
      });
      runs.push(run);
      return {
        get aborted() {
          return run.aborted;
        },
        abort: () => run.abort(),
        sendMessage: (text: string) =>
          run.sendMessage ? run.sendMessage(text) : Promise.resolve(false),
        events: (async function* () {
          for await (const event of run.events) {
            events.push(event);
            yield event;
          }
        })(),
      };
    },
  };
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    runtime,
    retryPolicy: { maxAttempts: 1 },
    mergePollMs: 0,
    ghCommand: gh,
    testsFirstEnabled: false,
  });
  const ticket = db.createTicket({
    title: "Complete the assigned ticket",
    goal: "Write the state file the board checks",
    out_of_scope: "Changes to other tickets",
    acceptance: "The state file says ready",
    likely_files: ["state.txt"],
    verify: options.verify ?? [],
  });
  db.confirmTicket(ticket.id);
  db.transition(ticket.id, "queued", { profile: "developer" });
  return {
    root,
    origin,
    db,
    ticket,
    spawns,
    events,
    post: (path: string, body: unknown, ticketToken?: string) =>
      app.request(`http://${HOST}${path}`, {
        method: "POST",
        headers: {
          host: HOST,
          origin: `http://${HOST}`,
          [ticketToken ? "x-zelio-ticket-token" : "x-zelio-token"]: ticketToken ?? token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    prompts: () =>
      readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { message: string; pid: number; cwd: string }),
  };
}

async function waitFor(check: () => boolean, label = "condition"): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`${label} never happened`);
    },
    { timeout: 15_000, interval: 10 },
  );
}

const stateCheck = { label: "State file", command: "grep -qx ready state.txt" };

describe("the board's completion gate", () => {
  it("commits, pushes, opens the PR and moves a verified ticket to Review", async () => {
    const { db, ticket, post, origin, root } = setup({
      writes: [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    const current = db.getTicket(ticket.id);
    const branch = current?.branch ?? "";
    expect(branch).not.toBe("");
    expect(current?.pr_url).toBe("https://github.com/o/r/pull/9");
    // The branch prefix names the commit type when it is one of the conventional types.
    expect(branch.startsWith("chore/")).toBe(true);
    expect(git(root, "log", "-1", "--format=%s", branch)).toBe(
      "chore: complete the assigned ticket",
    );
    expect(git(origin, "for-each-ref", "--format=%(refname:short)", "refs/heads")).toContain(
      branch,
    );
    const done = db.listComments(ticket.id).find((comment) => comment.type === "done");
    expect(done?.text).toContain("Verified by the board");
    await waitFor(() => db.latestAgentRun(ticket.id)?.state === "completed");
    const run = db.latestAgentRun(ticket.id);
    expect(run?.command_evidence).toContainEqual(
      expect.objectContaining({
        command: "pnpm check",
        outcome: "passed",
        revision: expect.any(String),
      }),
    );
    expect(run?.command_evidence).toContainEqual(
      expect.objectContaining({
        command: stateCheck.command,
        outcome: "passed",
        revision: null,
      }),
    );
    expect(db.listToolCalls(run!.id)).toContainEqual(
      expect.objectContaining({ tool: "bash", detail: "pnpm check", state: "done" }),
    );
  }, 30_000);

  it("sends the failure output back in-session and completes once the agent fixes it", async () => {
    const { db, ticket, post, prompts, root } = setup({
      writes: [
        { prompt: 1, path: "state.txt", content: "draft\n" },
        { prompt: 2, path: "state.txt", content: "ready\n" },
      ],
      verify: [stateCheck],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    const recorded = prompts();
    expect(recorded).toHaveLength(2);
    expect(recorded[1]?.message).toContain("The board ran this ticket's checks after your turn");
    expect(recorded[1]?.message).toContain('Check "State file" failed (exit code 1)');
    expect(recorded[1]?.pid).toBe(recorded[0]?.pid);
    expect(git(root, "log", "-1", "--format=%s", db.getTicket(ticket.id)?.branch ?? "")).toContain(
      "complete the assigned ticket",
    );
  }, 30_000);

  it("blocks the ticket with the failing check after the verification rounds run out", async () => {
    const { db, ticket, post, prompts } = setup({
      writes: [{ prompt: 1, path: "state.txt", content: "draft\n" }],
      verify: [stateCheck],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "blocked");
    await waitFor(() => db.latestAgentRun(ticket.id)?.state === "completed");

    expect(prompts()).toHaveLength(1 + MAX_VERIFY_ROUNDS);
    const blocked = db.getTicket(ticket.id);
    expect(blocked?.blocker_reason).toContain(
      `Check "State file" still fails after ${MAX_VERIFY_ROUNDS} verification rounds`,
    );
    expect(blocked?.blocker_reason).toContain("grep -qx ready state.txt");
  }, 30_000);

  it("requires the developer to finish its own check before the board runs checks", async () => {
    const { db, ticket, post, prompts } = setup({
      writes: [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck],
      selfVerification: "none",
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => prompts().length >= 2);

    expect(prompts()[1]?.message).toContain("Before handing this ticket to the board");
    expect(prompts()[1]?.message).toContain(stateCheck.command);
    expect(prompts()[1]?.message).not.toContain(
      "The board ran this ticket's checks after your turn",
    );
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.getTicket(ticket.id)?.pr_url).toBeFalsy();
  }, 30_000);

  it("counts a piped Verify run whose test summary passed", async () => {
    const { db, ticket, post, prompts } = setup({
      writes: [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck],
      selfVerification: "piped-pass",
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    expect(prompts()).toHaveLength(1);
  }, 30_000);

  it("treats a piped Verify run whose summary failed as failed, not done", async () => {
    const { db, ticket, post, prompts } = setup({
      writes: [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck],
      selfVerification: "piped-fail",
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => prompts().length >= 2);

    expect(prompts()[1]?.message).toContain("Before handing this ticket to the board");
    expect(prompts()[1]?.message).toContain("without piping the output through tail");
    const evidence = db.latestAgentRun(ticket.id)?.command_evidence ?? [];
    expect(evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ command: stateCheck.command, outcome: "failed" }),
        expect.objectContaining({
          command: `${stateCheck.command} 2>&1 | tail -15`,
          outcome: "failed",
        }),
      ]),
    );
  }, 30_000);

  it("sends a failed developer check back without treating it as a board check result", async () => {
    const { db, ticket, post, prompts } = setup({
      writes: [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck],
      selfVerification: "fail",
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => prompts().length >= 2);

    expect(prompts()[1]?.message).toContain("Before handing this ticket to the board");
    expect(prompts()[1]?.message).toContain(
      "still running, failed, or passed before your latest edits",
    );
    expect(prompts()[1]?.message).not.toContain(
      "The board ran this ticket's checks after your turn",
    );
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
  }, 30_000);

  it("asks for all missing checks in the same handoff", async () => {
    const second = { label: "Second check", command: "test -f state.txt" };
    const { ticket, post, prompts } = setup({
      writes: [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [stateCheck, second],
      selfVerification: "none",
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => prompts().length >= 2);
    expect(prompts()[1]?.message).toContain(stateCheck.command);
    expect(prompts()[1]?.message).toContain(second.command);
  }, 30_000);

  it("does not reuse an earlier pass while a newer invocation is still running", () => {
    const evidence = [
      { id: "prior", command: stateCheck.command, outcome: "passed" as const, revision: "tree-1" },
    ];
    expect(developerCheckPassed(stateCheck.command, evidence, [stateCheck.command], "tree-1")).toBe(
      false,
    );
    expect(developerCheckPassed(stateCheck.command, evidence, [], "tree-1")).toBe(true);
    expect(developerCheckPassed(stateCheck.command, evidence, [], "tree-2")).toBe(false);
    expect(
      developerCheckPassed(
        stateCheck.command,
        [
          ...evidence,
          { id: "newer", command: stateCheck.command, outcome: "failed", revision: null },
        ],
        [],
        "tree-1",
      ),
    ).toBe(false);
  });

  it("leaves a ticket without verify to the continuation path and runs no checks", async () => {
    const { db, ticket, post, prompts } = setup({ mode: "repeat" });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.latestAgentRun(ticket.id)?.state === "stalled");

    expect(prompts()).toHaveLength(1 + MAX_TURN_CONTINUATIONS);
    expect(prompts()[1]?.message).toContain("Continue the original ticket");
    expect(prompts()[1]?.message).not.toContain("VERIFY");
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
    expect(db.getTicket(ticket.id)?.pr_url).toBeFalsy();
    expect(db.latestAgentRun(ticket.id)?.command_evidence).toContainEqual(
      expect.objectContaining({
        command: "pnpm check",
        outcome: "passed",
        revision: expect.any(String),
      }),
    );
  }, 30_000);

  it("rejects a Review report on a verified ticket and keeps the run going", async () => {
    const { db, ticket, post, spawns, events } = setup({
      mode: "hold-first",
      verify: [stateCheck],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => events.some((event) => event.type === "text"));

    const ticketToken = spawns[0]?.env?.ZELIO_TICKET_TOKEN ?? "";
    const response = await post(
      `/api/tickets/${ticket.id}/report`,
      {
        outcome: "ready_for_review",
        summary: "Done",
        required_evidence: [
          {
            requirement: "State file",
            result: "met",
            evidence: "checked",
            command: stateCheck.command,
          },
        ],
        remaining_assurance: [],
      },
      ticketToken,
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("This ticket is verified by the board");
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
  }, 30_000);

  it("refuses a direct Review status move on a verified ticket", async () => {
    const { db, ticket, post, spawns, events } = setup({
      mode: "hold-first",
      verify: [stateCheck],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => events.some((event) => event.type === "text"));

    const ticketToken = spawns[0]?.env?.ZELIO_TICKET_TOKEN ?? "";
    const response = await post(`/api/tickets/${ticket.id}/status`, { to: "review" }, ticketToken);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("verified_by_board");
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
  }, 30_000);

  it("gives a verified run the verified doctrine, not the publish-it-yourself one", async () => {
    const { ticket, post, spawns } = setup({ mode: "hold-first", verify: [stateCheck] });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => spawns.length > 0);

    const system = spawns[0]?.systemPrompt ?? "";
    expect(system).toContain("What the board does, not you");
    expect(system).not.toContain("gh pr create");
    expect(system).not.toContain("git push -u origin HEAD");
  }, 30_000);

  it("tells the next developer run how long a Verify command took when the board ran it", async () => {
    const slowCheck = { label: "Slow state file", command: "sleep 1 && grep -qx ready state.txt" };
    const { db, ticket, post, spawns } = setup({
      writes: [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [slowCheck],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");
    await waitFor(() => db.latestAgentRun(ticket.id)?.state === "completed");
    // The first run had nothing measured yet, so its prompt carried no timing.
    expect(spawns[0]?.systemPrompt ?? "").not.toContain("last took");

    const measured = db.commandDurations(null, [slowCheck.command]).get(slowCheck.command) ?? 0;
    expect(measured).toBeGreaterThanOrEqual(1_000);

    const next = db.createTicket({
      title: "Another ticket with the same check",
      goal: "Write the state file again",
      out_of_scope: "Changes to other tickets",
      acceptance: "The state file says ready",
      likely_files: ["state.txt"],
      verify: [slowCheck],
    });
    db.confirmTicket(next.id);
    db.transition(next.id, "queued", { profile: "developer" });
    expect((await post(`/api/tickets/${next.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => spawns.length > 1);

    const system = spawns[1]?.systemPrompt ?? "";
    expect(system).toContain(
      `- \`${slowCheck.command}\` (last took ~${Math.round(measured / 1000)}s)`,
    );
    expect(system).toContain("never start a second copy");
    expect(system).toContain("-t '<name>'");
    await waitFor(() => db.getTicket(next.id)?.state === "review");
  }, 30_000);

  it("leaves a Verify command the board never timed exactly as it was", async () => {
    const timedCheck = { label: "Timed", command: "pnpm test test/agent-run.test.ts" };
    const { db, ticket, post, spawns, prompts } = setup({
      mode: "hold-first",
      verify: [stateCheck, timedCheck],
    });
    db.recordCommandDuration(null, timedCheck.command, 117_000);
    // A duration measured in another repository is not this one's.
    db.recordCommandDuration("other", stateCheck.command, 50_000);
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => spawns.length > 0);
    await waitFor(() => prompts().length > 0);

    const system = spawns[0]?.systemPrompt ?? "";
    expect(system).toContain(`- \`${timedCheck.command}\` (last took ~117s)`);
    expect(system).not.toContain(`${stateCheck.command}\` (last took`);
    expect(prompts()[0]?.message).toContain(`- State file: \`${stateCheck.command}\`\n`);
  }, 30_000);

  it("adds nothing to the prompt when no check has a recorded duration", async () => {
    const { ticket, post, spawns } = setup({ mode: "hold-first", verify: [stateCheck] });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => spawns.length > 0);

    const system = spawns[0]?.systemPrompt ?? "";
    expect(system).not.toContain("How long the checks take");
    expect(system).not.toContain("last took");
  }, 30_000);

  it("commits the work but never the untracked .env file", async () => {
    const { db, ticket, post, root } = setup({
      writes: [
        { prompt: 1, path: "state.txt", content: "ready\n" },
        { prompt: 1, path: ".env", content: "TOKEN=secret\n" },
      ],
      verify: [stateCheck],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    const branch = db.getTicket(ticket.id)?.branch ?? "";
    expect(git(root, "ls-tree", "-r", "--name-only", branch).split("\n")).toContain("state.txt");
    expect(git(root, "ls-tree", "-r", "--name-only", branch).split("\n")).not.toContain(".env");
    const worktree = git(root, "worktree", "list", "--porcelain")
      .split("\n")
      .find((line) => line.startsWith("worktree ") && line.includes(".zelio"))
      ?.slice("worktree ".length);
    expect(worktree && existsSync(join(worktree, ".env"))).toBe(true);
    const done = db.listComments(ticket.id).find((comment) => comment.type === "done");
    expect(done?.text).toContain(".env");
  }, 30_000);
  it("counts a check that passes on its rerun as passed, and notes it as flaky", async () => {
    // The first run creates the marker and fails; the rerun finds it and passes.
    const marker = join(tmpdir(), `zelio-flaky-${randomUUID()}`);
    const { db, ticket, post, prompts } = setup({
      writes: [{ prompt: 1, path: "state.txt", content: "ready\n" }],
      verify: [
        {
          label: "Flaky check",
          command: `test -f ${marker} || { touch ${marker}; exit 1; }; grep -qx ready state.txt`,
        },
      ],
    });
    try {
      expect(
        (await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status,
      ).toBe(200);
      await waitFor(() => db.getTicket(ticket.id)?.state === "review");

      // No failed round was counted, so the developer was never sent back.
      expect(prompts()).toHaveLength(1);
      expect(
        db
          .listComments(ticket.id)
          .some(
            (comment) =>
              comment.author === "zelio" &&
              comment.text.includes('Check "Flaky check" failed once and passed on rerun'),
          ),
      ).toBe(true);
    } finally {
      rmSync(marker, { force: true });
    }
  }, 30_000);

  it("tells a developer that repeats the same tool call four times once", async () => {
    const { db, ticket, post, prompts, events } = setup({
      mode: "repeat-tool",
      verify: [stateCheck],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    // The fixture's text comes after its six calls, so every call has been read.
    await waitFor(() => events.some((event) => event.type === "text"));
    await waitFor(() => prompts().some((item) => item.message.includes("same tool call")));

    const nudges = prompts().filter((item) => item.message.includes("same tool call"));
    expect(nudges).toHaveLength(1);
    expect(nudges[0]?.message).toBe(REPEAT_NUDGE);
    expect(db.getTicket(ticket.id)?.state).toBe("in_progress");
  }, 30_000);

  it("does not nudge a developer whose tool calls all differ", async () => {
    const { ticket, post, prompts, events } = setup({
      mode: "varied-tool",
      verify: [stateCheck],
    });
    expect((await post(`/api/tickets/${ticket.id}/transition`, { to: "in_progress" })).status).toBe(
      200,
    );
    await waitFor(() => events.some((event) => event.type === "text"));

    expect(prompts().some((item) => item.message.includes("same tool call"))).toBe(false);
  }, 30_000);
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}
