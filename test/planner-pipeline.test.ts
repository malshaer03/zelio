import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type {
  DraftCard,
  Plan,
  PlanMode,
  PlanningQuestion,
  ResearchFinding,
} from "../src/orchestrator/types.js";
import type { AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7433;
const HOST = `127.0.0.1:${PORT}`;

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const card = (over: Partial<DraftCard> = {}): DraftCard => ({
  id: "c1",
  title: "Weekly digests",
  goal: "Digests arrive once a week.",
  out_of_scope: "Daily digests.",
  acceptance: "A digest exists for the week that was.",
  likely_files: ["src/digest.ts"],
  rationale: "You said digests should be weekly.",
  assumed: [],
  decided: [],
  ...over,
});

const question = (text: string) => text as unknown as PlanningQuestion;

interface Turn {
  id: string;
  plan: Plan | null;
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

const found = (question: string): ResearchFinding => ({
  question,
  answer: `src/digest.ts:3 answers ${question}`,
  error: null,
  durationMs: 1,
});

/** A search that records each description, optionally held until the test releases it. */
function fakeSearch(gated = false) {
  const asked: string[] = [];
  let release = () => {};
  const gate = gated
    ? new Promise<void>((resolve) => {
        release = resolve;
      })
    : Promise.resolve();
  const search = async (description: string) => {
    asked.push(description);
    await gate;
    return [found("where"), found("tests"), found("related")];
  };
  return { asked, search, release };
}

interface Call {
  mode: PlanMode | undefined;
  research: ResearchFinding[] | undefined;
}

/** Each planner call gets the next scripted plan, and every call is recorded. */
function scriptedPlanner(plans: Plan[]) {
  const calls: Call[] = [];
  const plan = async (
    _messages: unknown,
    _brief: string,
    _draft: Plan | null,
    _board: unknown,
    _onStatus: unknown,
    _handoff: unknown,
    mode: PlanMode | undefined,
    _onStats: unknown,
    _attachments: unknown,
    _images: unknown,
    _thinking: unknown,
    research: ResearchFinding[] | undefined,
  ): Promise<Plan> => {
    calls.push({ mode, research });
    const next = plans[calls.length - 1];
    if (!next) throw new Error(`no scripted plan for call ${calls.length}`);
    return next;
  };
  return { calls, plan: plan as never };
}

/** A git repo with one source file and the test that imports it. */
function digestRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "zelio-pipeline-repo-"));
  made.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { env: GIT_ENV });
  git("init", "-q", "-b", "main");
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "test"));
  writeFileSync(
    join(root, "src", "digest.ts"),
    "export function sendDigest(cadence: string) {\n  return `digest ${cadence}`;\n}\n",
  );
  writeFileSync(
    join(root, "test", "digest.test.ts"),
    'import { sendDigest } from "../src/digest.js";\nit("sends a weekly digest", () => sendDigest("weekly"));\n',
  );
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return root;
}

describe("the reading and the draft", () => {
  it("drafts in the first pass from the search when the board has no linked repo", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { asked, search } = fakeSearch();
    const planner = scriptedPlanner([{ reply: "Drafted it.", questions: [], cards: [card()] }]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan, search });

    const response = await post(app, "/api/orchestrator/intent", token, { text: "weekly digests" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { conversation: Turn };
    expect(body.conversation.plan?.cards).toHaveLength(1);
    expect(body.conversation.plan).not.toHaveProperty("research");

    expect(asked).toEqual(["(new task) weekly digests"]);
    expect(planner.calls.map((call) => call.mode)).toEqual(["new-task"]);
    expect(planner.calls[0]!.research?.map((finding) => finding.question)).toEqual([
      "where",
      "tests",
      "related",
    ]);
  });

  it("asks in the first pass, and the answer turn drafts from the same reading", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { asked, search } = fakeSearch();
    const planner = scriptedPlanner([
      { reply: "One thing first.", questions: [question("Who reads it?")], cards: [card()] },
      { reply: "Drafted it.", questions: [], cards: [card()] },
    ]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan, search });

    const intent = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    const first = (await intent.json()) as { conversation: Turn };
    // Questions and the card arrive together; the dialog asks before it shows the card.
    expect(first.conversation.plan?.questions).toHaveLength(1);
    expect(first.conversation.plan?.cards).toHaveLength(1);

    const answer = await post(app, "/api/orchestrator/messages", token, {
      text: "The finance team reads it.",
      conversationId: first.conversation.id,
    });
    expect(answer.status).toBe(200);

    expect(planner.calls.map((call) => call.mode)).toEqual(["new-task", "new-task"]);
    expect(planner.calls[1]!.research).toEqual(planner.calls[0]!.research);
    // Searched once: the answer turn reads what the intent found.
    expect(asked).toHaveLength(1);
  });

  it("drafts once without findings when nothing reads the repo", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const planner = scriptedPlanner([{ reply: "Drafted it.", questions: [], cards: [card()] }]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan });

    const response = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    const body = (await response.json()) as { conversation: Turn };
    expect(body.conversation.plan?.cards).toHaveLength(1);
    expect(planner.calls.map((call) => call.mode)).toEqual(["new-task"]);
    expect(planner.calls[0]!.research).toBeUndefined();
  });

  it("reads this repo by code search, without spawning a model", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const spawned: AgentSpawnOptions[] = [];
    const runtime: AgentRuntime = {
      spawn(_cwd, _prompt, options = {}) {
        spawned.push(options);
        throw new Error("no model should run to read this repo");
      },
    };
    const planner = scriptedPlanner([{ reply: "Drafted it.", questions: [], cards: [card()] }]);
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: digestRepo(),
      plan: planner.plan,
      researchEnabled: true,
      runtime,
    });

    const response = await post(app, "/api/orchestrator/intent", token, {
      text: "send the digest weekly instead of daily",
    });
    expect(response.status).toBe(200);
    expect(spawned).toEqual([]);

    const [where, tests] = planner.calls[0]!.research ?? [];
    expect(where?.error).toBeNull();
    expect(where?.answer).toContain("src/digest.ts:1: export function sendDigest");
    expect(tests?.answer).toContain("test/digest.test.ts (covers src/digest.ts)");
  });

  it("keeps the intake for a board with a linked repo, and the answer turn waits for the reading", async () => {
    const db = new ZelioDb(":memory:");
    db.addRepo({ name: "cloud", root: tmpdir() });
    const token = generateToken();
    const { asked, search, release } = fakeSearch(true);
    const planner = scriptedPlanner([
      { reply: "One question.", questions: [question("Which team reads it?")], cards: [] },
      { reply: "Drafted it.", questions: [], cards: [card()] },
    ]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan, search });

    // The gate is shut: the intent can only return if the intake does not wait for the reading.
    const intent = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    const first = (await intent.json()) as { conversation: Turn };
    expect(first.conversation.plan?.questions).toHaveLength(1);
    expect(asked).toHaveLength(1);
    expect(planner.calls.map((call) => call.mode)).toEqual(["intake"]);

    const answer = post(app, "/api/orchestrator/messages", token, {
      text: "Finance.",
      conversationId: first.conversation.id,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The draft has not started: it waits for the reading the intent began.
    expect(planner.calls).toHaveLength(1);

    release();
    const response = await answer;
    expect(response.status).toBe(200);
    expect(planner.calls[1]!.mode).toBe("new-task");
    expect(planner.calls[1]!.research).toHaveLength(3);
  });

  it("records a row for the reading and the draft", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { search } = fakeSearch();
    const planner = scriptedPlanner([{ reply: "Drafted it.", questions: [], cards: [card()] }]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan, search });

    await post(app, "/api/orchestrator/intent", token, { text: "digests" });

    const rows = db.listPlannerTurns(50);
    expect(rows.map((row) => row.mode).toSorted()).toEqual(["new-task", "research"]);
    const reading = rows.find((row) => row.mode === "research");
    expect(reading).toMatchObject({ kind: "task", ok: true, questions: 3, cards: 0 });
  });
});
