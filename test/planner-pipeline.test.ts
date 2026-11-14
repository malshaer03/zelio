import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type {
  DraftCard,
  Plan,
  PlanMode,
  PlanningQuestion,
  ResearchFinding,
  ResearchQuestion,
} from "../src/orchestrator/types.js";
import type { AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { memorySetupStore } from "../src/setup/config.js";
import { createApp, type ResearchRunner } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7433;
const HOST = `127.0.0.1:${PORT}`;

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
const ask: ResearchQuestion = { question: "Where does the digest job run?", paths: ["src"] };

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

/** A fake runner that records what it was asked and answers each question in turn. */
function fakeResearch(delayMs = 0) {
  const asked: ResearchQuestion[][] = [];
  const runner: ResearchRunner = async (questions, onFinding) => {
    asked.push(questions);
    const findings: ResearchFinding[] = [];
    for (const [index, item] of questions.entries()) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const finding: ResearchFinding = {
        question: item.question,
        answer: `read ${item.question}`,
        error: null,
        durationMs: delayMs,
      };
      findings.push(finding);
      onFinding(finding, index + 1, questions.length);
    }
    return findings;
  };
  return { asked, runner };
}

/** A runner that holds every scout until the test releases them. */
function gatedResearch() {
  const started: ResearchQuestion[][] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runner: ResearchRunner = async (questions, onFinding) => {
    started.push(questions);
    await gate;
    return questions.map((item, index) => {
      const finding: ResearchFinding = {
        question: item.question,
        answer: `read ${item.question}`,
        error: null,
        durationMs: 0,
      };
      onFinding(finding, index + 1, questions.length);
      return finding;
    });
  };
  return { started, release, runner };
}

function scoutRuntime() {
  const spawned: { cwd: string; options: AgentSpawnOptions }[] = [];
  const runtime: AgentRuntime = {
    spawn(cwd, _prompt, options = {}) {
      spawned.push({ cwd, options });
      return {
        events: (async function* () {
          yield { type: "text", text: "Scout finding." };
          yield { type: "exit", code: 0, stderr: "", timedOut: false };
        })(),
        abort() {},
        aborted: false,
      };
    },
  };
  return { runtime, spawned };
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

describe("the intake, the reading and the draft", () => {
  it("asks questions first, then drafts with the reading the answer turn waited for", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { asked, runner } = fakeResearch();
    const planner = scriptedPlanner([
      {
        reply: "Two things first.",
        questions: [question("Who reads the digest?")],
        cards: [],
        research: [ask],
      },
      { reply: "Drafted it.", questions: [], cards: [card()] },
    ]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan, research: runner });

    const intent = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    expect(intent.status).toBe(200);
    const first = (await intent.json()) as { conversation: Turn };
    expect(first.conversation.plan?.questions).toHaveLength(1);
    expect(first.conversation.plan?.cards).toEqual([]);
    expect(first.conversation.plan).not.toHaveProperty("research");
    expect(asked[0]).toHaveLength(3);
    expect(asked[0]?.every((item) => item.question.includes("digests"))).toBe(true);

    const answer = await post(app, "/api/orchestrator/messages", token, {
      text: "The finance team reads it.",
      conversationId: first.conversation.id,
    });
    expect(answer.status).toBe(200);
    const second = (await answer.json()) as { conversation: Turn };
    expect(second.conversation.plan?.cards).toHaveLength(1);

    expect(planner.calls.map((call) => call.mode)).toEqual(["intake", "new-task"]);
    const findings = planner.calls[1]!.research;
    expect(findings).toHaveLength(3);
    expect(findings![0]!.question).toBe(asked[0]![0]!.question);
  });

  it("drafts in the same request when the intake asks nothing and drafts nothing", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { asked, runner } = fakeResearch();
    const planner = scriptedPlanner([
      { reply: "Looking.", questions: [], cards: [], research: [ask] },
      { reply: "Drafted it.", questions: [], cards: [card()] },
    ]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan, research: runner });

    const response = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { conversation: Turn };
    expect(body.conversation.plan?.cards).toHaveLength(1);
    expect(body.conversation.plan).not.toHaveProperty("research");

    expect(asked).toHaveLength(1);
    expect(planner.calls.map((call) => call.mode)).toEqual(["intake", "new-task"]);
    expect(planner.calls[1]!.research).toHaveLength(3);
  });

  it("ignores cards returned by intake and drafts after research", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { asked, runner } = fakeResearch();
    const planner = scriptedPlanner([
      { reply: "Small change.", questions: [], cards: [card()] },
      { reply: "Drafted.", questions: [], cards: [card()] },
    ]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan, research: runner });

    const response = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    const body = (await response.json()) as { conversation: Turn };
    expect(body.conversation.plan?.cards).toHaveLength(1);
    expect(asked).toHaveLength(1);
    expect(planner.calls.map((call) => call.mode)).toEqual(["intake", "new-task"]);
  });

  it("drafts once without findings when there is no research runner", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const planner = scriptedPlanner([
      { reply: "Looking.", questions: [], cards: [], research: [ask] },
      { reply: "Drafted it.", questions: [], cards: [card()] },
    ]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan });

    const response = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    const body = (await response.json()) as { conversation: Turn };
    expect(body.conversation.plan?.cards).toHaveLength(1);
    expect(planner.calls.map((call) => call.mode)).toEqual(["intake", "new-task"]);
    expect(planner.calls[1]!.research).toBeUndefined();
  });

  it("starts the scouts before the intake is called", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { asked, runner } = fakeResearch();
    const planner = scriptedPlanner([{ reply: "Looking.", questions: [], cards: [card()] }]);
    const intake = planner.plan as unknown as (...args: unknown[]) => Promise<Plan>;
    let scoutsAtIntake = -1;
    const plan = ((...args: unknown[]) => {
      if (planner.calls.length === 0) scoutsAtIntake = asked.length;
      return intake(...args);
    }) as never;
    const app = createApp({ db, token, port: PORT, plan, research: runner });

    await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    expect(scoutsAtIntake).toBe(1);
  });

  it("runs research on the dialog-selected planner harness and model", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const planner = scriptedPlanner([
      { reply: "One question.", questions: [question("Which team reads it?")], cards: [] },
      { reply: "Drafted it.", questions: [], cards: [card()] },
    ]);
    const { runtime, spawned } = scoutRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: planner.plan,
      researchEnabled: true,
      runtime,
      harness: "pi",
      setup: memorySetupStore({
        harness: "pi",
        developerModel: "pi-developer-model",
        plannerModel: "pi-planner-model",
      }),
    });

    const intent = await post(app, "/api/orchestrator/intent", token, {
      text: "digests",
      harness: "codex",
      model: "codex-dialog-model",
    });
    const first = (await intent.json()) as { conversation: Turn };
    await post(app, "/api/orchestrator/messages", token, {
      text: "Finance.",
      conversationId: first.conversation.id,
    });

    expect(spawned).toHaveLength(3);
    expect(spawned.map(({ options }) => [options.command, options.model])).toEqual(
      Array.from({ length: 3 }, () => ["codex", "codex-dialog-model"]),
    );
  });

  it("does not fall back to the board developer model for another selected harness", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const planner = scriptedPlanner([
      { reply: "One question.", questions: [question("Which team reads it?")], cards: [] },
    ]);
    const { runtime, spawned } = scoutRuntime();
    const app = createApp({
      db,
      token,
      port: PORT,
      plan: planner.plan,
      researchEnabled: true,
      runtime,
      harness: "pi",
      setup: memorySetupStore({ harness: "pi", developerModel: "pi-developer-model" }),
    });

    await post(app, "/api/orchestrator/intent", token, { text: "digests", harness: "codex" });

    expect(spawned).toHaveLength(3);
    expect(spawned.map(({ options }) => [options.command, options.model])).toEqual(
      Array.from({ length: 3 }, () => ["codex", undefined]),
    );
  });

  it("returns questions while scouts are still reading, and the answer turn waits for them", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { started, release, runner } = gatedResearch();
    const planner = scriptedPlanner([
      { reply: "One question.", questions: [question("Which team reads it?")], cards: [] },
      { reply: "Drafted it.", questions: [], cards: [card()] },
    ]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan, research: runner });

    // The gate is shut: the intent can only return if it does not wait for the scouts.
    const intent = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    const first = (await intent.json()) as { conversation: Turn };
    expect(first.conversation.plan?.questions).toHaveLength(1);
    expect(started).toHaveLength(1);
    expect(planner.calls.map((call) => call.mode)).toEqual(["intake"]);

    const answer = post(app, "/api/orchestrator/messages", token, {
      text: "Finance.",
      conversationId: first.conversation.id,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The draft has not started: it waits for the reading the intake began.
    expect(planner.calls).toHaveLength(1);

    release();
    const response = await answer;
    expect(response.status).toBe(200);
    expect(planner.calls[1]!.mode).toBe("new-task");
    expect(planner.calls[1]!.research).toHaveLength(3);
  });

  it("records a row for the intake, the reading and the draft", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const { runner } = fakeResearch();
    const planner = scriptedPlanner([
      {
        reply: "One question.",
        questions: [question("Which team reads it?")],
        cards: [],
        research: [ask],
      },
      { reply: "Drafted it.", questions: [], cards: [card()] },
    ]);
    const app = createApp({ db, token, port: PORT, plan: planner.plan, research: runner });

    const intent = await post(app, "/api/orchestrator/intent", token, { text: "digests" });
    const first = (await intent.json()) as { conversation: Turn };
    await post(app, "/api/orchestrator/messages", token, {
      text: "Finance.",
      conversationId: first.conversation.id,
    });

    const rows = db.listPlannerTurns(50);
    expect(rows.map((row) => row.mode).sort()).toEqual(["intake", "new-task", "research"]);
    const reading = rows.find((row) => row.mode === "research");
    expect(reading).toMatchObject({ kind: "task", ok: true, questions: 3, cards: 0 });
  });
});
