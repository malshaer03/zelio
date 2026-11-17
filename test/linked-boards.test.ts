import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { buildPrompt } from "../src/orchestrator/runtime.js";
import type {
  DraftCard,
  LinkedBoardBrief,
  Plan,
  PlanMode,
  ResearchFinding,
  ResearchQuestion,
} from "../src/orchestrator/types.js";
import type { AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import {
  describeRepo,
  liveBoardFor,
  readRegistry,
  registerBoard,
  unregisterBoard,
} from "../src/repo/linked-boards.js";
import { createApp, type ResearchRunner } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { memorySetupStore } from "../src/setup/config.js";

const PORT = 7435;
const HOST = `127.0.0.1:${PORT}`;
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  made.push(path);
  return path;
}

/** A project repository folder, with a package.json description when given. */
function repoDir(parent: string, name: string, description?: string): string {
  const root = join(parent, name);
  mkdirSync(root, { recursive: true });
  if (description) writeFileSync(join(root, "package.json"), JSON.stringify({ description }));
  return root;
}

const card = (over: Partial<DraftCard> = {}): DraftCard => ({
  id: "",
  title: "Open the ticket from a push notification",
  goal: "Tapping a push notification opens that ticket.",
  out_of_scope: "Notification grouping.",
  acceptance:
    "Tapping a nudge for T-1 opens T-1's panel; a nudge with no ticketId opens the board.",
  likely_files: ["src/web/public/sw.js"],
  rationale: "You said the tap should land on the ticket.",
  assumed: [],
  decided: [],
  ...over,
});

const cloudCard = (over: Partial<DraftCard> = {}): DraftCard =>
  card({
    title: "Forward ticketId in the push relay",
    goal: "The relay's push payload carries the ticketId the board sent.",
    acceptance: "A nudge posted with ticketId T-1 reaches the push payload with ticketId T-1.",
    likely_files: ["apps/api/src/relay.ts"],
    board: "cloud",
    ...over,
  });

interface Call {
  mode: PlanMode | undefined;
  research: ResearchFinding[] | undefined;
  linked: LinkedBoardBrief[] | undefined;
}

function scriptedPlanner(plans: Plan[]) {
  const calls: Call[] = [];
  const plan = async (...args: unknown[]): Promise<Plan> => {
    calls.push({
      mode: args[6] as PlanMode | undefined,
      research: args[11] as ResearchFinding[] | undefined,
      linked: args[13] as LinkedBoardBrief[] | undefined,
    });
    const next = plans[calls.length - 1];
    if (!next) throw new Error(`no scripted plan for call ${calls.length}`);
    return next;
  };
  return { calls, plan: plan as never };
}

function fakeResearch() {
  const asked: ResearchQuestion[][] = [];
  const runner: ResearchRunner = async (questions, onFinding) => {
    asked.push(questions);
    return questions.map((item, index) => {
      const finding: ResearchFinding = {
        question: item.question,
        answer: item.board ? `${item.board}: apps/api/src/relay.ts:40 builds the payload` : "read",
        error: null,
        durationMs: 0,
        ...(item.board ? { board: item.board } : {}),
      };
      onFinding(finding, index + 1, questions.length);
      return finding;
    });
  };
  return { asked, runner };
}

async function post(
  app: ReturnType<typeof createApp>,
  path: string,
  token: string,
  body: unknown,
): Promise<Response> {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** This board with one project repo named `cloud`, and a scripted planner. */
function boardWithRepo(plans: Plan[]) {
  const parent = tempDir("zelio-repos-");
  const cloudRoot = repoDir(parent, "cloud", "The cloud API and push relay");
  const db = new ZelioDb(":memory:");
  db.addRepo({ name: "cloud", root: cloudRoot });
  const token = generateToken();
  const planner = scriptedPlanner(plans);
  const research = fakeResearch();
  const app = createApp({
    db,
    token,
    port: PORT,
    maxRunning: 0,
    plan: planner.plan,
    research: research.runner,
  });
  return { app, db, token, planner, research, cloudRoot };
}

const alive = (pid: number) => pid !== 909;

describe("the machine's board registry", () => {
  it("keeps one row per repository and forgets only the closing process's own row", () => {
    const parent = tempDir("zelio-registry-");
    const file = join(parent, "home", "boards.json");
    const api = repoDir(join(parent, "work"), "api");
    const web = repoDir(join(parent, "side"), "web");

    registerBoard(file, { root: api, port: 7412, pid: 202 });
    registerBoard(file, { root: web, port: 7414, pid: 404 });
    registerBoard(file, { root: api, port: 7412, pid: 303 });
    expect(readRegistry(file).map((entry) => [basename(entry.root), entry.pid])).toEqual([
      ["web", 404],
      ["api", 303],
    ]);

    unregisterBoard(file, { root: api, pid: 999 });
    expect(readRegistry(file)).toHaveLength(2);
    unregisterBoard(file, { root: api, pid: 303 });
    expect(readRegistry(file).map((entry) => basename(entry.root))).toEqual(["web"]);
  });

  it("finds another live board in the same repository, never itself or a dead one", () => {
    const parent = tempDir("zelio-live-board-");
    const file = join(parent, "home", "boards.json");
    const api = repoDir(join(parent, "work"), "api");
    const web = repoDir(join(parent, "side"), "web");
    registerBoard(file, { root: api, port: 7400, pid: 202 });
    registerBoard(file, { root: web, port: 7401, pid: 303 });

    expect(liveBoardFor(file, api, { selfPid: 1, alive })).toMatchObject({ port: 7400, pid: 202 });
    expect(liveBoardFor(file, api, { selfPid: 202, alive })).toBeNull();
    expect(liveBoardFor(file, join(parent, "elsewhere"), { selfPid: 1, alive })).toBeNull();

    registerBoard(file, { root: api, port: 7400, pid: 909 });
    expect(liveBoardFor(file, api, { selfPid: 1, alive })).toBeNull();
  });

  it("describes a repository from its package.json, else from its README", () => {
    const parent = tempDir("zelio-describe-");
    const manifest = repoDir(parent, "cloud", "Cloud API and relay");
    const docs = repoDir(parent, "docs");
    writeFileSync(join(docs, "README.md"), "# Docs\n\nThe handbook for the board.\n");

    expect(describeRepo(manifest)).toBe("Cloud API and relay");
    expect(describeRepo(docs)).toBe("The handbook for the board.");
  });
});

describe("a new-task card for a project repository", () => {
  it("uses the dialog's planner choice for linked-board scouts too", async () => {
    const parent = tempDir("zelio-selected-research-");
    const homeRoot = repoDir(parent, "home");
    const cloudRoot = repoDir(parent, "cloud");
    const db = new ZelioDb(":memory:");
    db.addRepo({ name: "cloud", root: cloudRoot });
    const token = generateToken();
    const planner = scriptedPlanner([
      { reply: "This touches cloud.", questions: [], cards: [], boards: ["cloud"] },
      { reply: "Drafted.", questions: [], cards: [cloudCard()], boards: ["cloud"] },
    ]);
    const spawned: { cwd: string; options: AgentSpawnOptions }[] = [];
    const runtime: AgentRuntime = {
      spawn(cwd, _prompt, options = {}) {
        spawned.push({ cwd, options });
        return {
          events: (async function* () {
            yield { type: "text", text: "Cloud route finding." };
            yield { type: "exit", code: 0, stderr: "", timedOut: false };
          })(),
          abort() {},
          aborted: false,
        };
      },
    };
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: homeRoot,
      plan: planner.plan,
      researchEnabled: true,
      runtime,
      harness: "pi",
      setup: memorySetupStore({ harness: "pi" }),
    });

    const response = await post(app, "/api/orchestrator/intent", token, {
      text: "tapping a push notification opens that ticket",
      harness: "codex",
      model: "codex-dialog-model",
    });

    expect(response.status).toBe(200);
    // The home repo is read by code search; only the linked repo gets a model scout.
    expect(spawned.map(({ cwd, options }) => [cwd, options.command, options.model])).toEqual([
      [cloudRoot, "codex", "codex-dialog-model"],
    ]);
  });

  it("asks nothing, reads the repository the intake names, and drafts its card for it", async () => {
    const { app, db, token, planner, research, cloudRoot } = boardWithRepo([
      { reply: "This touches the relay too.", questions: [], cards: [], boards: ["cloud"] },
      { reply: "Two cards, one per repository.", questions: [], cards: [card(), cloudCard()] },
    ]);

    const intent = await post(app, "/api/orchestrator/intent", token, {
      text: "tapping a push notification opens that ticket",
    });
    expect(intent.status).toBe(200);
    const { conversation } = (await intent.json()) as {
      conversation: { id: string; plan: Plan };
    };
    expect(conversation.plan.questions).toEqual([]);
    expect(planner.calls.map((call) => call.mode)).toEqual(["intake", "new-task"]);
    expect(planner.calls[0]!.linked).toEqual([
      { name: "cloud", root: cloudRoot, description: "The cloud API and push relay" },
    ]);
    // The intake's named repository is read by a scout before the draft.
    expect(research.asked.flat().filter((item) => item.board === "cloud")).toHaveLength(1);
    expect(planner.calls[1]!.linked?.map((repo) => repo.name)).toEqual(["cloud"]);
    expect(planner.calls[1]!.research?.some((finding) => finding.board === "cloud")).toBe(true);
    expect(conversation.plan.boards).toEqual(["cloud"]);
    expect(conversation.plan.cards.map((item) => item.board ?? null)).toEqual([null, "cloud"]);

    // The card for the repository is created on this board, with its repo set.
    const created = await post(app, "/api/tickets", token, {
      ...conversation.plan.cards[1],
      conversationId: conversation.id,
    });
    expect(created.status).toBe(201);
    const local = await post(app, "/api/tickets", token, {
      ...conversation.plan.cards[0],
      conversationId: conversation.id,
    });
    expect(local.status).toBe(201);
    const byTitle = (title: string) => db.listTickets().find((item) => item.title === title);
    expect(byTitle(cloudCard().title)).toMatchObject({ repo: "cloud" });
    expect(byTitle(card().title)?.repo ?? null).toBeNull();
  });

  it("refuses a card for a repository this board does not have", async () => {
    const { app, db, token } = boardWithRepo([]);
    const unknown = await post(app, "/api/tickets", token, { ...cloudCard(), board: "elsewhere" });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toBe(
      "elsewhere is not a repository on this board",
    );
    expect(db.listTickets()).toEqual([]);
  });

  it("drops a card for a repository that is not on this board, and says so", async () => {
    const { app, token } = boardWithRepo([
      { reply: "Two repositories.", questions: [], cards: [], boards: ["cloud"] },
      {
        reply: "Drafted.",
        questions: [],
        cards: [card(), cloudCard({ board: "elsewhere" })],
      },
    ]);
    const intent = await post(app, "/api/orchestrator/intent", token, { text: "push taps" });
    const { conversation } = (await intent.json()) as { conversation: { plan: Plan } };

    expect(conversation.plan.cards.map((item) => item.title)).toEqual([card().title]);
    expect(conversation.plan.reply).toContain("Left out a card for elsewhere");
    expect(conversation.plan.reply).toContain("not on this board");
    expect(conversation.plan.boards).toEqual(["cloud"]);
  });

  it("offers every repository to the draft, and reads only the ones the intake named", async () => {
    const { app, token, planner, research } = boardWithRepo([
      { reply: "Only this repository.", questions: [], cards: [] },
      { reply: "Drafted.", questions: [], cards: [card()] },
    ]);
    await post(app, "/api/orchestrator/intent", token, { text: "a copy change" });

    expect(planner.calls[1]!.linked?.map((repo) => repo.name)).toEqual(["cloud"]);
    expect(research.asked.flat().some((item) => item.board)).toBe(false);
  });
});

describe("project repos in the planner's prompt", () => {
  const messages = [{ role: "user" as const, content: "(new task) push taps" }];
  const repos: LinkedBoardBrief[] = [
    { name: "cloud", root: "/repos/cloud", description: "The cloud API" },
  ];
  const prompt = (mode: PlanMode | undefined) =>
    buildPrompt(messages, "", null, [], null, mode, 0, null, [], [], 0, repos);

  it("names repositories to the intake, and gives the draft their paths", () => {
    expect(prompt("intake")).toContain("<project-repos>");
    expect(prompt("intake")).toContain("- cloud — The cloud API");
    expect(prompt("intake")).toContain('"boards"');
    expect(prompt("intake")).not.toContain("/repos/cloud");
    expect(prompt("new-task")).toContain("<project-repos>");
    expect(prompt("new-task")).toContain("- cloud — /repos/cloud — The cloud API");
    expect(prompt("new-task")).toContain('"board": "<name>"');
    expect(prompt(undefined)).not.toContain("<project-repos>");
  });
});
