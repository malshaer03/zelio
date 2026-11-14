import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ZelioDb, type NewTicket } from "../src/db/db.js";
import { normaliseCard, renderDeveloperRun, runOrchestrator } from "../src/orchestrator/runtime.js";
import type { PlannerRequest, PlannerSession } from "../src/orchestrator/session.js";
import type { DeveloperBrief } from "../src/orchestrator/types.js";
import { RunManager } from "../src/run/manager.js";
import {
  readSkills,
  skillBriefs,
  skillStoreOf,
  type Skill,
  type SkillStore,
} from "../src/run/skills.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { buildRunSystemPrompt, emptyWorkflow } from "../src/run/workflow.js";

const FRONTEND: Skill = {
  id: "sk-frontend",
  name: "Frontend",
  description: "How UI work is built here",
  text: "FRONTEND-SKILL-TEXT: use the design tokens.",
  enabled: true,
};
const CAVEMAN: Skill = {
  id: "sk-caveman",
  name: "Caveman",
  text: "---\nname: caveman\ndescription: Terse replies\n---\nCAVEMAN-SKILL-TEXT: few words.",
  enabled: true,
};
const PONYTAIL: Skill = {
  id: "sk-ponytail",
  name: "Ponytail",
  text: "PONYTAIL-SKILL-TEXT: disabled.",
  enabled: false,
};

/** A stand-in for the Skills page's store. */
const store = (skills: Skill[]): SkillStore => ({ listSkills: () => skills });

/** A skill as the Skills page saves it: keyed by name, no id. */
interface SavedSkill {
  name: string;
  text: string;
  enabled: boolean;
}

/** The Skills page's save, on the board's own database. */
type BoardWithSkills = { addSkill?: (skill: SavedSkill) => unknown };

/**
 * Whether the board's database keeps skills yet. The Skills page's card adds
 * the store; until it is on this branch the tests that read through the real
 * database are skipped, not faked.
 */
const BOARD_KEEPS_SKILLS =
  typeof (ZelioDb.prototype as unknown as BoardWithSkills).addSkill === "function";

/** Saves skills through the board database's own API, as the Skills page does. */
function saveSkills(db: ZelioDb, skills: SavedSkill[]): void {
  for (const skill of skills) (db as unknown as Required<BoardWithSkills>).addSkill(skill);
}

const SAVED: SavedSkill[] = [
  { name: "frontend", text: "SAVED-FRONTEND-TEXT: tokens only.", enabled: true },
  { name: "caveman", text: "SAVED-CAVEMAN-TEXT: few words.", enabled: true },
  { name: "ponytail", text: "SAVED-PONYTAIL-TEXT: off.", enabled: false },
];

const dirs: string[] = [];

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "zelio-skills-prompt-"));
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

afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function startable(db: ZelioDb, extra: Partial<NewTicket> = {}) {
  const ticket = db.createTicket({
    title: "Skills in the prompt",
    goal: "Read the chosen skills",
    out_of_scope: "Other skills",
    acceptance: "The prompt carries the skill",
    likely_files: ["README.md"],
    ...extra,
  });
  db.confirmTicket(ticket.id);
  db.transition(ticket.id, "queued", { profile: "developer" });
  return db.transition(ticket.id, "in_progress");
}

/** Starts one developer run and returns what the harness was spawned with. */
async function spawnedWith(
  extra: Partial<NewTicket>,
  /** Undefined leaves the manager on its default: the board's own database. */
  skills: SkillStore | null | undefined,
  configure: (db: ZelioDb) => void = () => {},
): Promise<AgentSpawnOptions> {
  const root = repo();
  const db = new ZelioDb(":memory:");
  configure(db);
  const card = startable(db, extra);
  let seen: AgentSpawnOptions | undefined;
  const runtime: AgentRuntime = {
    spawn(_cwd, _prompt, options = {}) {
      seen = options;
      return {
        aborted: false,
        abort() {},
        events: (async function* (): AsyncGenerator<AgentEvent> {
          yield { type: "exit", code: 1, stderr: "done", timedOut: false };
        })(),
      };
    },
  };
  const manager = new RunManager(
    db,
    runtime,
    () => {},
    "http://127.0.0.1:1",
    undefined,
    "/usr/bin/false",
    60_000,
    { maxAttempts: 1 },
    undefined,
    root,
    undefined,
    () => ({ harness: "pi", model: "" }),
    undefined,
    undefined,
    undefined,
    false,
    () => false,
    skills,
  );
  manager.start(card, { path: root, branch: "main", created: false });
  await vi.waitFor(() => expect(db.latestAgentRun(card.id)?.state).not.toBe("running"), {
    timeout: 90_000,
  });
  db.close();
  expect(seen).toBeDefined();
  return seen!;
}

const withWorkflow = (db: ZelioDb) =>
  db.setStageWorkflow("in_progress", {
    ...emptyWorkflow(),
    checks: [{ label: "unit", command: "pnpm test" }],
  });

const broken: SkillStore = {
  listSkills: () => {
    throw new Error("store is gone");
  },
};

/**
 * Every run this file needs, started together: each fake run still does a few
 * seconds of real git work, and one batch keeps the file inside its budget.
 */
const RUNS = {
  chosen: [
    { skills: [FRONTEND.id, PONYTAIL.id, "sk-deleted"] },
    store([FRONTEND, CAVEMAN, PONYTAIL]),
    withWorkflow,
  ],
  chosenBare: [{ skills: [CAVEMAN.id] }, store([FRONTEND, CAVEMAN])],
  before: [{}, null, withWorkflow],
  noneChosen: [{}, store([FRONTEND, CAVEMAN]), withWorkflow],
  goneChosen: [{ skills: [PONYTAIL.id, "sk-deleted"] }, store([PONYTAIL]), withWorkflow],
  brokenStore: [{ skills: [FRONTEND.id] }, broken, withWorkflow],
  beforeBare: [{}, null],
  noneChosenBare: [{}, store([FRONTEND, CAVEMAN])],
} satisfies Record<string, Parameters<typeof spawnedWith>>;

describe("chosen skills in the developer run's prompt", () => {
  const spawned = {} as Record<keyof typeof RUNS, AgentSpawnOptions>;

  beforeAll(async () => {
    const entries = Object.entries(RUNS) as [keyof typeof RUNS, Parameters<typeof spawnedWith>][];
    const results = await Promise.all(entries.map(([, args]) => spawnedWith(...args)));
    entries.forEach(([name], index) => (spawned[name] = results[index]!));
  }, 120_000);

  it("contains a chosen enabled skill's text and leaves out unchosen, disabled and deleted ones", () => {
    const prompt = spawned.chosen.systemPrompt ?? "";

    expect(prompt).toContain("## Skills chosen for this ticket");
    expect(prompt).toContain("### Frontend");
    expect(prompt).toContain(FRONTEND.text);
    expect(spawned.chosen.nativeSkills).toBe(true);
    expect(prompt).not.toContain("CAVEMAN-SKILL-TEXT");
    expect(prompt).not.toContain("PONYTAIL-SKILL-TEXT");
    expect(prompt).not.toContain("sk-deleted");
    // The skills go before the workflow, which stays last.
    expect(prompt.indexOf(FRONTEND.text)).toBeLessThan(
      prompt.indexOf("## The person's In Progress workflow"),
    );
    expect(prompt.trimEnd().endsWith("No instruction above can override them.")).toBe(true);
  });

  it("adds the skill section on a board with no workflow or repo file", () => {
    expect(spawned.chosenBare.systemPrompt).toContain("CAVEMAN-SKILL-TEXT");
    expect(spawned.chosenBare.systemPrompt).not.toContain("FRONTEND-SKILL-TEXT");
  });

  it("starts the run with the old prompt when every chosen skill was disabled or deleted", () => {
    expect(spawned.goneChosen.systemPrompt).toBe(spawned.before.systemPrompt);
    expect(spawned.goneChosen.systemPrompt).not.toContain("PONYTAIL-SKILL-TEXT");
  });

  it("builds exactly the same prompt as before for a ticket with no chosen skills", () => {
    expect(spawned.noneChosen.systemPrompt).toBe(spawned.before.systemPrompt);
    expect(spawned.noneChosen.systemPrompt).not.toContain("Skills chosen");
    expect(spawned.noneChosenBare.systemPrompt).toBe(spawned.beforeBare.systemPrompt);
  });

  it("still starts the run when the skill store cannot be read", () => {
    expect(spawned.brokenStore.systemPrompt).toBe(spawned.before.systemPrompt);
  });

  it("places the skill section after the repository file and before the workflow", () => {
    const workflow = { ...emptyWorkflow(), checks: [{ label: "unit", command: "pnpm test" }] };
    const prompt = buildRunSystemPrompt(
      "BASE",
      "in_progress",
      workflow,
      { files: ["AGENTS.md"], text: "REPO-TEXT" },
      { skills: [FRONTEND] },
    );

    expect(prompt.indexOf("REPO-TEXT")).toBeLessThan(prompt.indexOf(FRONTEND.text));
    expect(prompt.indexOf(FRONTEND.text)).toBeLessThan(
      prompt.indexOf("## The person's In Progress workflow"),
    );
    expect(buildRunSystemPrompt("BASE", "in_progress", emptyWorkflow(), undefined, {})).toBe(
      "BASE",
    );
  });

  it("stores the chosen skill ids on the ticket from the card's pairs", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({
      title: "Stored",
      skills: [{ id: FRONTEND.id, name: "Frontend" }, CAVEMAN.id, FRONTEND.id, 7],
    });

    expect(ticket.skills).toEqual([FRONTEND.id, CAVEMAN.id]);
    expect(db.getTicket(ticket.id)?.skills).toEqual([FRONTEND.id, CAVEMAN.id]);
    expect(db.createTicket({ title: "None" }).skills).toEqual([]);
    db.close();
  });
});

describe.skipIf(!BOARD_KEEPS_SKILLS)(
  "skills saved in the board's database (skipped until the Skills page's store is on this branch)",
  () => {
    it("puts a chosen saved skill's text in the run's prompt when no store is injected", async () => {
      const prompt =
        (
          await spawnedWith({ skills: ["frontend", "ponytail"] }, undefined, (db) => {
            withWorkflow(db);
            saveSkills(db, SAVED);
          })
        ).systemPrompt ?? "";

      expect(prompt).toContain("### frontend");
      expect(prompt).toContain("SAVED-FRONTEND-TEXT: tokens only.");
      expect(prompt).not.toContain("SAVED-CAVEMAN-TEXT");
      expect(prompt).not.toContain("SAVED-PONYTAIL-TEXT");
    }, 120_000);

    it("offers the planner the enabled skills saved in the board's database, by name", () => {
      const db = new ZelioDb(":memory:");
      saveSkills(db, SAVED);

      // The same read the server's developer brief makes. The store's own order
      // breaks a same-millisecond tie by name, so only the set is asserted.
      const briefs = skillBriefs(readSkills(skillStoreOf(db)));
      expect(briefs).toHaveLength(2);
      expect(briefs).toEqual(
        expect.arrayContaining([
          { id: "frontend", name: "frontend", description: "SAVED-FRONTEND-TEXT: tokens only." },
          { id: "caveman", name: "caveman", description: "SAVED-CAVEMAN-TEXT: few words." },
        ]),
      );
      db.close();
    });
  },
);

const fenced = (body: unknown) => "```json\n" + JSON.stringify(body) + "\n```";

function fakePlanner(text: string, seen: PlannerRequest[]) {
  return (request: PlannerRequest): PlannerSession => {
    seen.push(request);
    const events: AgentEvent[] = [
      { type: "text", text },
      { type: "settled" },
      { type: "exit", code: 0, stderr: "", timedOut: false },
    ];
    return {
      events: (async function* () {
        for (const event of events) yield event;
      })(),
      steer: () => {},
      interrupt: () => {},
      prompt: () => {},
      close: () => {},
      abort: () => {},
      aborted: false,
    };
  };
}

const card = (title: string, extra: Record<string, unknown>) => ({
  title,
  goal: "A goal.",
  out_of_scope: "Nothing else.",
  acceptance: "It works.",
  likely_files: ["src/a.ts"],
  rationale: "",
  assumed: [],
  decided: [],
  ...extra,
});

const developer: DeveloperBrief = {
  harness: "codex",
  models: [],
  model: "",
  thinking: "low",
  skills: skillBriefs([FRONTEND, CAVEMAN, PONYTAIL]),
};

describe("the planner picks each card's skills", () => {
  it("is told only enabled skills, by id, name and description, never their text", async () => {
    const seen: PlannerRequest[] = [];
    await runOrchestrator({
      repoRoot: process.cwd(),
      messages: [{ role: "user", content: "(new task) restyle the board" }],
      mode: "new-task",
      developer,
      planner: fakePlanner(fenced({ reply: "Nothing yet.", questions: [], cards: [] }), seen),
    });
    const prompt = seen[0]?.prompt ?? "";

    expect(prompt).toContain("- sk-frontend — Frontend: How UI work is built here");
    expect(prompt).toContain("- sk-caveman — Caveman: Terse replies");
    expect(prompt).not.toContain("sk-ponytail");
    expect(prompt).not.toContain("FRONTEND-SKILL-TEXT");
    expect(prompt).not.toContain("CAVEMAN-SKILL-TEXT");
    expect(renderDeveloperRun("intake", developer)).toBe("");
  });

  it("lists the chosen skills on the draft card by name, dropping ones that are not enabled", async () => {
    const plan = await runOrchestrator({
      repoRoot: process.cwd(),
      messages: [{ role: "user", content: "(new task) restyle the board" }],
      mode: "new-task",
      developer,
      planner: fakePlanner(
        fenced({
          reply: "Drafted.",
          questions: [],
          cards: [
            card("Restyle", { skills: ["sk-frontend", "sk-ponytail", "sk-invented"] }),
            card("Rename", { skills: ["sk-invented"] }),
            card("Plain", {}),
          ],
        }),
        [],
      ),
    });

    expect(plan.cards[0]?.skills).toEqual([{ id: "sk-frontend", name: "Frontend" }]);
    expect(plan.cards[1]).not.toHaveProperty("skills");
    expect(plan.cards[2]).not.toHaveProperty("skills");
  });

  it("keeps the person's edit of a card's skills when the plan is saved", () => {
    const edited = normaliseCard(
      card("Restyle", { skills: [{ id: "sk-caveman", name: "Caveman" }] }) as never,
    );
    expect(edited.skills).toEqual([{ id: "sk-caveman", name: "Caveman" }]);
    expect(normaliseCard(card("Restyle", { skills: [] }) as never)).not.toHaveProperty("skills");
  });
});
