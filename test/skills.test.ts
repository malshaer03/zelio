import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { CODING_AGENT_PROMPT } from "../src/run/prompt.js";
import type { AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7455;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];

function tempDir(prefix = "zelio-skills-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repo(): string {
  const dir = tempDir("zelio-skills-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(path = ":memory:") {
  const db = new ZelioDb(path);
  const token = generateToken();
  return { db, token, app: createApp({ db, token, port: PORT, mergePollMs: 0 }) };
}

function request(
  app: ReturnType<typeof createApp>,
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  return app.request(`http://${HOST}${path}`, {
    method: init.method ?? "GET",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

interface SkillBody {
  id: string;
  name: string;
  text: string;
  created_at: string;
  updated_at: string;
}

interface ProfileBody {
  name: string;
  model: string;
  harness: string;
  thinking: string;
  touchesRepo: boolean;
  extraPrompt: string;
  skills: string[];
}

async function skillsOf(app: ReturnType<typeof createApp>, token: string): Promise<SkillBody[]> {
  const response = await request(app, token, "/api/skills");
  expect(response.status).toBe(200);
  return ((await response.json()) as { skills: SkillBody[] }).skills;
}

async function profilesOf(
  app: ReturnType<typeof createApp>,
  token: string,
): Promise<ProfileBody[]> {
  const response = await request(app, token, "/api/profiles");
  expect(response.status).toBe(200);
  return ((await response.json()) as { profiles: ProfileBody[] }).profiles;
}

async function createSkill(
  app: ReturnType<typeof createApp>,
  token: string,
  name: string,
  text: string,
): Promise<SkillBody> {
  const response = await request(app, token, "/api/skills", {
    method: "POST",
    body: { name, text },
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { skill: SkillBody }).skill;
}

function queued(db: ZelioDb, profile = "developer"): Ticket {
  const ticket = db.createTicket({
    title: "Add email digests",
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    likely_files: ["src/digest/"],
  });
  db.confirmTicket(ticket.id);
  return db.transition(ticket.id, "queued", { profile });
}

function capturingRuntime() {
  const calls: { prompt: string; options?: AgentSpawnOptions }[] = [];
  const runtime: AgentRuntime = {
    spawn(_cwd, prompt, options = {}) {
      calls.push({ prompt, options });
      return {
        aborted: false,
        abort() {},
        events: (async function* () {
          yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
        })(),
      };
    },
  };
  return { calls, runtime };
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    // oxlint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${label} never happened`);
}

describe("skills library", () => {
  it("stores a skill and returns it after a restart on the same database", async () => {
    const file = join(tempDir(), "zelio.db");
    const first = setup(file);
    const skill = await createSkill(
      first.app,
      first.token,
      "Migrations",
      "Read the migration order before editing the schema.",
    );

    expect(await skillsOf(first.app, first.token)).toEqual([skill]);
    first.db.close();

    const second = setup(file);
    expect(await skillsOf(second.app, second.token)).toEqual([skill]);
    second.db.close();
  });

  it("refuses an empty name or text and leaves the table unchanged", async () => {
    const { app, token } = setup();
    const skill = await createSkill(app, token, "Keep me", "This row must survive bad input.");

    for (const body of [
      { name: "", text: "text" },
      { name: "Name", text: "" },
      { name: "   ", text: "text" },
      { name: "Name", text: "   " },
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      const response = await request(app, token, "/api/skills", { method: "POST", body });
      expect(response.status).toBe(400);
    }

    for (const body of [{}, { name: "", text: "text" }, { name: "Name", text: "" }]) {
      // oxlint-disable-next-line no-await-in-loop
      const response = await request(app, token, `/api/skills/${skill.id}`, {
        method: "PUT",
        body,
      });
      expect(response.status).toBe(400);
    }

    expect(await skillsOf(app, token)).toEqual([skill]);
  });

  it("ignores profile permission fields in a skill body", async () => {
    const { app, token } = setup();
    const before = await profilesOf(app, token);

    const response = await request(app, token, "/api/skills", {
      method: "POST",
      body: {
        name: "Focus",
        text: "Read the failing test before changing the code.",
        model: "not-a-model",
        harness: "not-a-harness",
        thinking: "max",
        touchesRepo: false,
      },
    });
    expect(response.status).toBe(201);

    expect(await profilesOf(app, token)).toEqual(before);
  });

  it("attaches skills to a profile and reads the ids back immediately", async () => {
    const { app, token } = setup();
    const before = await profilesOf(app, token);
    expect(before.every((profile) => Array.isArray(profile.skills))).toBe(true);

    const first = await createSkill(app, token, "First", "Follow the first instruction.");
    const second = await createSkill(app, token, "Second", "Follow the second instruction.");

    const response = await request(app, token, "/api/profiles/developer", {
      method: "PUT",
      body: { skills: [second.id, first.id] },
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { profile: ProfileBody }).profile.skills).toEqual([
      second.id,
      first.id,
    ]);

    const reloaded = await profilesOf(app, token);
    expect(reloaded.find((profile) => profile.name === "developer")?.skills).toEqual([
      second.id,
      first.id,
    ]);
  });

  it("appends skills after the profile's extra prompt inside the block", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    db.updateProfile("developer", { extraPrompt: "Prefer the existing mailer queue." });
    const skill = db.createSkill({
      name: "Targeted tests",
      text: "Run the targeted test file before the full suite.",
    });
    db.updateProfile("developer", { skills: [skill.id] });
    const token = generateToken();
    const ticket = queued(db);
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime, mergePollMs: 0 });

    const response = await request(app, token, `/api/tickets/${ticket.id}/transition`, {
      method: "POST",
      body: { to: "in_progress" },
    });
    expect(response.status).toBe(200);
    await waitFor(() => calls.length > 0, "the run to spawn");

    const system = calls[0]?.options?.systemPrompt ?? "";
    expect(system.slice(0, CODING_AGENT_PROMPT.length)).toBe(CODING_AGENT_PROMPT);
    const blockAt = system.indexOf("## Extra instructions");
    const extraAt = system.indexOf("Prefer the existing mailer queue.");
    const skillAt = system.indexOf("Run the targeted test file before the full suite.");
    expect(blockAt).toBeGreaterThan(CODING_AGENT_PROMPT.length);
    expect(extraAt).toBeGreaterThan(blockAt);
    expect(skillAt).toBeGreaterThan(extraAt);
    expect(system.indexOf("</extra-instructions>")).toBeGreaterThan(skillAt);
  });

  it("leaves an unattached profile's prompt exactly as it is today", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const ticket = queued(db);
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime, mergePollMs: 0 });

    const response = await request(app, token, `/api/tickets/${ticket.id}/transition`, {
      method: "POST",
      body: { to: "in_progress" },
    });
    expect(response.status).toBe(200);
    await waitFor(() => calls.length > 0, "the run to spawn");

    expect(calls[0]?.options?.systemPrompt).toBeUndefined();
  });

  it("clears attachments on reset but keeps the skills rows", async () => {
    const { app, token } = setup();
    const skill = await createSkill(app, token, "Keep me", "The library outlives a profile reset.");
    await request(app, token, "/api/profiles/developer", {
      method: "PUT",
      body: { skills: [skill.id] },
    });

    const response = await request(app, token, "/api/profiles/reset", { method: "POST" });
    expect(response.status).toBe(200);
    const resetProfiles = ((await response.json()) as { profiles: ProfileBody[] }).profiles;
    expect(resetProfiles.every((profile) => profile.skills.length === 0)).toBe(true);
    expect(await skillsOf(app, token)).toEqual([skill]);
  });

  it("deletes an attached skill and still starts the next run under that profile", async () => {
    const repoRoot = repo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const skill = db.createSkill({ name: "Temporary", text: "This instruction will be deleted." });
    db.updateProfile("developer", { skills: [skill.id] });
    const ticket = queued(db);
    const { calls, runtime } = capturingRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime, mergePollMs: 0 });

    const removed = await request(app, token, `/api/skills/${skill.id}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(db.getProfile("developer")?.skills).toEqual([]);

    const response = await request(app, token, `/api/tickets/${ticket.id}/transition`, {
      method: "POST",
      body: { to: "in_progress" },
    });
    expect(response.status).toBe(200);
    await waitFor(() => calls.length > 0, "the run to spawn");

    // The deleted skill leaves no empty header behind: same prompt as today.
    expect(calls[0]?.options?.systemPrompt).toBeUndefined();
  });
});
