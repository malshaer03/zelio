import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import {
  listLinkedBoards,
  registerBoard,
  unregisterBoard,
  type LinkedBoard,
} from "../src/repo/linked-boards.js";
import { createApp, type ResearchRunner } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7435;
const HOST = `127.0.0.1:${PORT}`;
const CLOUD_PORT = 7436;
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  made.push(path);
  return path;
}

/** A repository folder with a board in it: `.zelio/` and, optionally, its token. */
function boardRepo(parent: string, name: string, token?: string): string {
  const root = join(parent, name);
  mkdirSync(join(root, ".zelio"), { recursive: true });
  if (token) writeFileSync(join(root, ".zelio", "token"), `${token}\n`);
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

const cloudCard = (): DraftCard =>
  card({
    title: "Forward ticketId in the push relay",
    goal: "The relay's push payload carries the ticketId the board sent.",
    acceptance: "A nudge posted with ticketId T-1 reaches the push payload with ticketId T-1.",
    likely_files: ["apps/api/src/relay.ts"],
    board: "cloud",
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

/** Two boards: this one, with a scripted planner, and a cloud board it can file on. */
function twoBoards(plans: Plan[], options: { running?: boolean } = {}) {
  const parent = tempDir("zelio-linked-");
  const cloudToken = generateToken();
  const cloudRoot = boardRepo(parent, "cloud", cloudToken);
  const cloudDb = new ZelioDb(":memory:");
  // Nothing runs: a confirmed card waits in the queue, which is what filing proves.
  const cloud = createApp({ db: cloudDb, token: cloudToken, port: CLOUD_PORT, maxRunning: 0 });
  const forwarded: string[] = [];
  const board: LinkedBoard = {
    name: "cloud",
    root: cloudRoot,
    description: "The cloud API and push relay",
    port: CLOUD_PORT,
    running: options.running ?? true,
  };

  const db = new ZelioDb(":memory:");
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
    linkedBoards: () => [board],
    boardFetch: async (input, init) => {
      forwarded.push(`${init.method} ${new URL(input).pathname}`);
      return cloud.request(input, init);
    },
  });
  return { app, db, token, cloudDb, planner, research, forwarded };
}

describe("the machine's board registry", () => {
  it("lists the other boards whose repositories still hold a board", () => {
    const parent = tempDir("zelio-registry-");
    const file = join(parent, "home", "boards.json");
    const here = boardRepo(parent, "zelio");
    const cloud = boardRepo(parent, "zelio-cloud");
    writeFileSync(
      join(cloud, "package.json"),
      JSON.stringify({ description: "Cloud API and relay" }),
    );
    const gone = join(parent, "gone");
    mkdirSync(gone);

    registerBoard(file, { root: here, port: 7411, pid: 101 });
    registerBoard(file, { root: cloud, port: 7412, pid: 202 });
    registerBoard(file, { root: gone, port: 7413, pid: 303 });

    const boards = listLinkedBoards({ file, self: here, alive: (pid) => pid === 202 });
    expect(boards).toEqual([
      {
        name: "zelio-cloud",
        root: expect.stringMatching(/zelio-cloud$/),
        description: "Cloud API and relay",
        port: 7412,
        running: true,
      },
    ]);
  });

  it("forgets only the closing process's own row, and tells same-named folders apart", () => {
    const parent = tempDir("zelio-registry-");
    const file = join(parent, "boards.json");
    const here = boardRepo(parent, "here");
    const a = boardRepo(join(parent, "work"), "api");
    const b = boardRepo(join(parent, "side"), "api");
    registerBoard(file, { root: a, port: 7412, pid: 202 });
    registerBoard(file, { root: b, port: 7414, pid: 404 });

    expect(listLinkedBoards({ file, self: here, alive: () => false }).map((x) => x.name)).toEqual([
      "side-api",
      "work-api",
    ]);

    unregisterBoard(file, { root: a, pid: 999 });
    expect(listLinkedBoards({ file, self: here })).toHaveLength(2);
    unregisterBoard(file, { root: a, pid: 202 });
    expect(listLinkedBoards({ file, self: here }).map((x) => x.name)).toEqual(["api"]);
  });
});

describe("a new-task card for another repository's board", () => {
  it("asks before including the board, reads it, and files its card there", async () => {
    const { app, db, token, cloudDb, planner, research, forwarded } = twoBoards([
      { reply: "This touches the relay too.", questions: [], cards: [], boards: ["cloud"] },
      { reply: "Two cards, one per repository.", questions: [], cards: [card(), cloudCard()] },
    ]);

    const intent = await post(app, "/api/orchestrator/intent", token, {
      text: "tapping a push notification opens that ticket",
    });
    expect(intent.status).toBe(200);
    const first = (await intent.json()) as { conversation: { id: string; plan: Plan } };
    // The board's own question, not the model's: its answer decides where cards go.
    const asked = first.conversation.plan.questions[0]!;
    expect(asked.id).toBe("board-cloud");
    expect(asked.text).toContain("cloud");
    expect(asked.options.map((option) => option.id)).toEqual(["include", "skip"]);
    expect(first.conversation.plan.cards).toEqual([]);
    expect(planner.calls[0]!.linked).toEqual([
      expect.objectContaining({ name: "cloud", description: "The cloud API and push relay" }),
    ]);
    // A scout started reading the other repository while the person decides.
    expect(research.asked.flat().filter((item) => item.board === "cloud")).toHaveLength(1);

    const answer = await post(app, "/api/orchestrator/messages", token, {
      text: "Include it.",
      conversationId: first.conversation.id,
      answers: [{ questionId: "board-cloud", optionId: "include" }],
    });
    expect(answer.status).toBe(200);
    const second = (await answer.json()) as { conversation: { plan: Plan } };
    expect(second.conversation.plan.boards).toEqual(["cloud"]);
    expect(second.conversation.plan.cards.map((item) => item.board ?? null)).toEqual([
      null,
      "cloud",
    ]);
    const draft = planner.calls[1]!;
    expect(draft.mode).toBe("new-task");
    expect(draft.linked?.map((board) => board.name)).toEqual(["cloud"]);
    expect(draft.research?.some((finding) => finding.board === "cloud")).toBe(true);

    // A card for the other board can never be created here.
    const stray = await post(app, "/api/tickets", token, cloudCard());
    expect(stray.status).toBe(400);
    expect(db.listTickets()).toEqual([]);

    const filed = await post(app, "/api/boards/cloud/tickets", token, {
      ...second.conversation.plan.cards[1],
      conversationId: first.conversation.id,
    });
    expect(filed.status).toBe(201);
    expect(forwarded).toEqual([
      "POST /api/tickets",
      expect.stringMatching(/^POST \/api\/tickets\/.+\/confirm$/),
    ]);
    const [ticket] = cloudDb.listTickets();
    expect(ticket).toMatchObject({ title: "Forward ticketId in the push relay", state: "queued" });
    expect((ticket!.context ?? []).join("\n")).toContain(
      "Original user intent: (new task) tapping a push notification opens that ticket",
    );
    expect(db.listTickets()).toEqual([]);
  });

  it("drafts for this repository only when the person turns the board down", async () => {
    const { app, token, planner } = twoBoards([
      { reply: "This touches the relay too.", questions: [], cards: [], boards: ["cloud"] },
      // A planner that writes the card anyway does not get it past the person.
      { reply: "Drafted.", questions: [], cards: [card(), cloudCard()] },
    ]);
    const intent = await post(app, "/api/orchestrator/intent", token, { text: "push taps" });
    const first = (await intent.json()) as { conversation: { id: string } };

    const answer = await post(app, "/api/orchestrator/messages", token, {
      text: "Just this repo.",
      conversationId: first.conversation.id,
      answers: [{ questionId: "board-cloud", optionId: "skip" }],
    });
    const second = (await answer.json()) as { conversation: { plan: Plan } };

    expect(planner.calls[1]!.linked).toEqual([]);
    expect(planner.calls[1]!.research?.some((finding) => finding.board)).toBe(false);
    expect(second.conversation.plan.cards.map((item) => item.title)).toEqual([card().title]);
    expect(second.conversation.plan.reply).toContain("Left out a card for cloud");
    expect(second.conversation.plan).not.toHaveProperty("boards");
  });

  it("files nothing when the other board is not running", async () => {
    const { app, token, cloudDb, forwarded } = twoBoards([], { running: false });
    const response = await post(app, "/api/boards/cloud/tickets", token, cloudCard());
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain(
      "The cloud board is not running",
    );
    expect(forwarded).toEqual([]);
    expect(cloudDb.listTickets()).toEqual([]);

    const unknown = await post(app, "/api/boards/elsewhere/tickets", token, cloudCard());
    expect(unknown.status).toBe(404);
  });
});

describe("linked boards in the planner's prompt", () => {
  const messages = [{ role: "user" as const, content: "(new task) push taps" }];
  const boards: LinkedBoardBrief[] = [
    { name: "cloud", root: "/repos/cloud", description: "The cloud API" },
  ];
  const prompt = (mode: PlanMode | undefined) =>
    buildPrompt(messages, "", null, [], null, mode, 0, null, [], [], 0, boards);

  it("names candidates to the intake, and paths only to the draft", () => {
    expect(prompt("intake")).toContain("- cloud — The cloud API");
    expect(prompt("intake")).toContain('"boards"');
    expect(prompt("intake")).not.toContain("/repos/cloud");
    expect(prompt("new-task")).toContain("- cloud — /repos/cloud — The cloud API");
    expect(prompt("new-task")).toContain('"board": "<name>"');
    expect(prompt(undefined)).not.toContain("<linked-boards>");
  });
});
