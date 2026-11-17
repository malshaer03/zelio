import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7469;
const HOST = `127.0.0.1:${PORT}`;
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};
const temporary: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repository(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-planner-choice-repo-"));
  temporary.push(dir);
  writeFileSync(join(dir, "README.md"), "planner choice integration test\n");
  git(dir, "init", "-q");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

function request(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: `http://${HOST}`,
      "x-zelio-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function captureRuntime() {
  const calls: Array<{ options: AgentSpawnOptions }> = [];
  const runtime: AgentRuntime = {
    spawn(_cwd, _prompt, options = {}) {
      calls.push({ options });
      return {
        aborted: false,
        abort() {},
        events: (async function* () {
          yield { type: "exit", code: 0, stderr: "", timedOut: false } satisfies AgentEvent;
        })(),
      };
    },
  };
  return { calls, runtime };
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("planner harness provenance", () => {
  it("persists and executes the person's developer harness even when planner choice is off", async () => {
    const repoRoot = repository();
    const db = new ZelioDb(":memory:");
    db.setBoardSettings({ plannerChoiceEnabled: false });
    const token = generateToken();
    const { calls, runtime } = captureRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      runtime,
      mergePollMs: 0,
      listModels: async (command) => ({
        models: command === "pi" ? ["pi-work"] : ["codex-work"],
        error: null,
      }),
    });
    const response = await request(app, "/api/tickets", token, {
      title: "Work",
      goal: "Make it work",
      out_of_scope: "Other work",
      acceptance: "Works",
      likely_files: ["README.md"],
      developer_harness: "pi",
      model: "pi-work",
    });
    expect(response.status).toBe(201);
    const { ticket } = (await response.json()) as { ticket: Ticket };
    expect(db.getTicket(ticket.id)).toMatchObject({ developer_harness: "pi", model: "pi-work" });
    expect((await request(app, `/api/tickets/${ticket.id}/confirm`, token, {})).status).toBe(200);
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0), {
      timeout: 15_000,
      interval: 10,
    });
    expect(calls[0]?.options).toMatchObject({ command: "pi", model: "pi-work" });
    const invalid = await request(app, "/api/tickets", token, {
      title: "Invalid",
      developer_harness: "arbitrary-shell",
    });
    expect(invalid.status).toBe(400);
  });
  it("keeps the actual planner choice through edits, ticket persistence, restart, and the run", async () => {
    const repoRoot = repository();
    const storeDir = mkdtempSync(join(tmpdir(), "zelio-planner-choice-db-"));
    temporary.push(storeDir);
    const dbFile = join(storeDir, "board.sqlite");
    const token = generateToken();
    const db = new ZelioDb(dbFile);
    const plannerCalls: Array<{ model: unknown; harness: unknown }> = [];
    const listed: string[] = [];
    const listModels = async (command: string) => {
      listed.push(command);
      return {
        models: command === "pi" ? ["pi-work", "pi-planner"] : ["codex-work", "codex-planner"],
        error: null,
      };
    };
    const plan = ((...args: unknown[]) => {
      plannerCalls.push({ model: args[14], harness: args[15] });
      const cardModel = args[15] === "pi" ? "pi-work" : "codex-work";
      return Promise.resolve({
        reply: "Drafted the work.",
        questions: [],
        cards: [
          {
            id: "planner-card",
            title: "Add reconnect handling",
            goal: "The board reconnects after a socket drop.",
            out_of_scope: "Offline writes.",
            acceptance: "The board reloads data after reconnecting.",
            likely_files: ["src/web/lib/api.ts"],
            rationale: "Restore the live connection.",
            assumed: [],
            decided: [],
            model: cardModel,
          },
        ],
      });
    }) as never;
    const planningApp = createApp({
      db,
      token,
      port: PORT,
      repoRoot,
      mergePollMs: 0,
      plan,
      listModels,
    });

    const draftedResponse = await request(planningApp, "/api/orchestrator/intent", token, {
      text: "Add reconnect handling",
      harness: "codex",
      model: "codex-planner",
    });
    expect(draftedResponse.status).toBe(200);
    const drafted = (await draftedResponse.json()) as {
      conversation: {
        id: string;
        plannerHarness: string;
        plannerModel: string;
        plan: { cards: Array<Record<string, unknown>> };
      };
    };
    expect(plannerCalls).toEqual([{ model: "codex-planner", harness: "codex" }]);
    expect(drafted.conversation).toMatchObject({
      plannerHarness: "codex",
      plannerModel: "codex-planner",
    });

    const switchedResponse = await request(planningApp, "/api/orchestrator/messages", token, {
      text: "Use the Pi harness and its planner model",
      conversationId: drafted.conversation.id,
      harness: "pi",
      model: "pi-planner",
    });
    expect(switchedResponse.status).toBe(200);
    const switched = (await switchedResponse.json()) as {
      conversation: { id: string; plannerHarness: string; plannerModel: string | null };
    };
    expect(plannerCalls[1]).toEqual({ model: "pi-planner", harness: "pi" });
    expect(switched.conversation).toMatchObject({
      plannerHarness: "pi",
      plannerModel: "pi-planner",
    });

    const followupResponse = await request(planningApp, "/api/orchestrator/messages", token, {
      text: "Use the Pi default for the developer model",
      conversationId: switched.conversation.id,
      harness: "pi",
      model: "",
    });
    expect(followupResponse.status).toBe(200);
    const followup = (await followupResponse.json()) as {
      conversation: {
        id: string;
        plannerHarness: string;
        plannerModel: string | null;
        plan: { cards: Array<Record<string, unknown>> };
      };
    };
    expect(plannerCalls[2]).toEqual({ model: "", harness: "pi" });
    expect(followup.conversation).toMatchObject({ plannerHarness: "pi", plannerModel: null });
    expect(followup.conversation.plan.cards[0]).toMatchObject({ model: "pi-work" });

    const card = { ...followup.conversation.plan.cards[0]!, title: "Reconnect after a drop" };
    const editedResponse = await planningApp.request(`http://${HOST}/api/orchestrator/plan`, {
      method: "PUT",
      headers: {
        host: HOST,
        origin: `http://${HOST}`,
        "x-zelio-token": token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ cards: [card], conversationId: followup.conversation.id }),
    });
    expect(editedResponse.status).toBe(200);
    const edited = (await editedResponse.json()) as {
      conversation: { plan: { cards: Array<Record<string, unknown>> } };
    };
    expect(edited.conversation.plan.cards[0]).toMatchObject({
      title: "Reconnect after a drop",
      model: "pi-work",
    });

    const createdResponse = await request(planningApp, "/api/tickets", token, {
      ...edited.conversation.plan.cards[0],
      conversationId: followup.conversation.id,
      plannerHarness: "claude",
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as { ticket: Ticket };
    expect(created.ticket).toMatchObject({ model: "pi-work", planner_harness: "pi" });
    db.close();

    const restartedDb = new ZelioDb(dbFile);
    const { calls, runtime } = captureRuntime();
    const runApp = createApp({
      db: restartedDb,
      token,
      port: PORT,
      repoRoot,
      runtime,
      mergePollMs: 0,
      listModels,
    });
    expect(restartedDb.getConversation(followup.conversation.id)).toMatchObject({
      plannerHarness: "pi",
      plannerModel: null,
    });
    expect(restartedDb.getTicket(created.ticket.id)).toMatchObject({
      model: "pi-work",
      planner_harness: "pi",
    });
    const confirmed = await request(runApp, `/api/tickets/${created.ticket.id}/confirm`, token, {});
    expect(confirmed.status).toBe(200);
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0), {
      timeout: 15_000,
      interval: 10,
    });
    expect(calls[0]?.options).toMatchObject({ command: "pi", model: "pi-work" });
    expect(restartedDb.latestAgentRun(created.ticket.id)?.model).toBe("pi-work");
    expect(listed).toContain("pi");
  });
});
