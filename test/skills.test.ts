import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { githubSkillLink } from "../src/skills.js";

const PORT = 7451;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const made: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-skills-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(path = ":memory:") {
  const db = new ZelioDb(path);
  const token = generateToken();
  return { db, token, app: createApp({ db, token, port: PORT }) };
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
  name: string;
  text: string;
  source: string;
  enabled: boolean;
}

async function skillsOf(app: ReturnType<typeof createApp>, token: string): Promise<SkillBody[]> {
  const response = await request(app, token, "/api/skills");
  expect(response.status).toBe(200);
  return ((await response.json()) as { skills: SkillBody[] }).skills;
}

/** Answers every fetch the import makes. A Response with a url stands in for a redirect. */
function stubGitHub(answer: (url: string) => Response | Error): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const result = answer(url);
    if (result instanceof Error) throw result;
    return result;
  });
  return calls;
}

const FRONTEND_FILE = "---\nname: frontend\n---\n# Frontend\nKeep the layout plain.\n";
const BLOB_LINK = "https://github.com/acme/skills/blob/main/frontend/SKILL.md";
const RAW_OF_BLOB = "https://raw.githubusercontent.com/acme/skills/main/frontend/SKILL.md";

describe("skills store and API", () => {
  it("starts empty and lists skills in the order they were added", async () => {
    const { app, token } = setup();
    expect(await skillsOf(app, token)).toEqual([]);

    const first = await request(app, token, "/api/skills", {
      method: "POST",
      body: { name: "caveman", text: "Talk short." },
    });
    expect(first.status).toBe(201);
    expect(((await first.json()) as { skill: SkillBody }).skill).toEqual({
      name: "caveman",
      text: "Talk short.",
      source: "",
      enabled: true,
    });
    await request(app, token, "/api/skills", {
      method: "POST",
      body: { name: "ponytail", text: "Name things plainly." },
    });

    expect((await skillsOf(app, token)).map((skill) => skill.name)).toEqual([
      "caveman",
      "ponytail",
    ]);
  });

  it("keeps an edited text and a switched-off skill across a restart", async () => {
    const file = join(tempDir(), "zelio.db");
    const first = setup(file);
    await request(first.app, first.token, "/api/skills", {
      method: "POST",
      body: { name: "caveman", text: "Talk short." },
    });
    const edited = await request(first.app, first.token, "/api/skills/caveman", {
      method: "PUT",
      body: { text: "Talk short, then stop." },
    });
    expect(edited.status).toBe(200);
    const toggled = await request(first.app, first.token, "/api/skills/caveman", {
      method: "PUT",
      body: { enabled: false },
    });
    expect(((await toggled.json()) as { skill: SkillBody }).skill).toMatchObject({
      text: "Talk short, then stop.",
      enabled: false,
    });
    first.db.close();

    // The same file, a new server: the saved text and the switch are what GET returns.
    const second = setup(file);
    expect(await skillsOf(second.app, second.token)).toEqual([
      {
        name: "caveman",
        text: "Talk short, then stop.",
        source: "",
        enabled: false,
      },
    ]);
    second.db.close();
  });

  it("refuses an empty name, empty text, a non-boolean switch and a duplicate name", async () => {
    const { app, token } = setup();
    await request(app, token, "/api/skills", {
      method: "POST",
      body: { name: "caveman", text: "Talk short." },
    });

    const noName = await request(app, token, "/api/skills", {
      method: "POST",
      body: { name: "   ", text: "Some text." },
    });
    expect(noName.status).toBe(400);
    expect(((await noName.json()) as { error: string }).error).toContain("name is required");

    const noText = await request(app, token, "/api/skills", {
      method: "POST",
      body: { name: "frontend", text: "  " },
    });
    expect(noText.status).toBe(400);

    const badSwitch = await request(app, token, "/api/skills", {
      method: "POST",
      body: { name: "frontend", text: "Plain layout.", enabled: "yes" },
    });
    expect(badSwitch.status).toBe(400);

    const duplicate = await request(app, token, "/api/skills", {
      method: "POST",
      body: { name: "caveman", text: "Another." },
    });
    expect(duplicate.status).toBe(409);

    const emptyEdit = await request(app, token, "/api/skills/caveman", {
      method: "PUT",
      body: { text: "" },
    });
    expect(emptyEdit.status).toBe(400);

    const missing = await request(app, token, "/api/skills/nothing", {
      method: "PUT",
      body: { enabled: false },
    });
    expect(missing.status).toBe(404);

    // Every refusal left the one saved skill as it was.
    expect(await skillsOf(app, token)).toEqual([
      { name: "caveman", text: "Talk short.", source: "", enabled: true },
    ]);
  });

  it("loads a GitHub blob link as the file's text, and saves it only when confirmed", async () => {
    const { app, token } = setup();
    const calls = stubGitHub(() => new Response(FRONTEND_FILE, { status: 200 }));

    const imported = await request(app, token, "/api/skills/import", {
      method: "POST",
      body: { url: `  ${BLOB_LINK}  ` },
    });
    expect(imported.status).toBe(200);
    expect(((await imported.json()) as { skill: unknown }).skill).toEqual({
      name: "frontend",
      text: FRONTEND_FILE,
      source: BLOB_LINK,
    });
    expect(calls).toEqual([RAW_OF_BLOB]);
    // Loading is a draft: nothing is stored until the person confirms it.
    expect(await skillsOf(app, token)).toEqual([]);

    const confirmed = await request(app, token, "/api/skills", {
      method: "POST",
      body: { name: "frontend", text: FRONTEND_FILE, source: BLOB_LINK },
    });
    expect(confirmed.status).toBe(201);
    expect(await skillsOf(app, token)).toEqual([
      { name: "frontend", text: FRONTEND_FILE, source: BLOB_LINK, enabled: true },
    ]);
  });

  it("keeps an imported skill and its enabled state after a restart", async () => {
    const file = join(tempDir(), "zelio.db");
    stubGitHub(() => new Response(FRONTEND_FILE, { status: 200 }));
    const first = setup(file);
    await request(first.app, first.token, "/api/skills", {
      method: "POST",
      body: { name: "frontend", text: FRONTEND_FILE, source: BLOB_LINK },
    });
    await request(first.app, first.token, "/api/skills/frontend", {
      method: "PUT",
      body: { enabled: false },
    });
    first.db.close();

    const second = setup(file);
    expect(await skillsOf(second.app, second.token)).toEqual([
      { name: "frontend", text: FRONTEND_FILE, source: BLOB_LINK, enabled: false },
    ]);
    second.db.close();
  });

  it("reads a raw.githubusercontent link as it is, naming the skill after its folder", async () => {
    const { app, token } = setup();
    const raw = "https://raw.githubusercontent.com/acme/skills/main/caveman/SKILL.md";
    const calls = stubGitHub(() => new Response("Talk short.", { status: 200 }));

    const imported = await request(app, token, "/api/skills/import", {
      method: "POST",
      body: { url: raw },
    });
    expect(((await imported.json()) as { skill: unknown }).skill).toEqual({
      name: "caveman",
      text: "Talk short.",
      source: raw,
    });
    expect(calls).toEqual([raw]);
  });

  it("refuses a link that is not a GitHub file without making any request", async () => {
    const { app, token } = setup();
    const calls = stubGitHub(() => new Response("never read", { status: 200 }));
    const refused = [
      "not a link",
      "http://github.com/acme/skills/blob/main/frontend/SKILL.md",
      "https://example.com/skills/frontend/SKILL.md",
      "https://github.com.evil.example/acme/skills/blob/main/frontend/SKILL.md",
      "https://github.com/acme/skills",
      "https://github.com/acme/skills/tree/main/frontend",
      "https://raw.githubusercontent.com/acme/skills",
    ];

    for (const url of refused) {
      const response = await request(app, token, "/api/skills/import", {
        method: "POST",
        body: { url },
      });
      expect(response.status, url).toBe(400);
      expect(((await response.json()) as { error: string }).error, url).toBeTruthy();
    }
    expect(calls).toEqual([]);
    expect(await skillsOf(app, token)).toEqual([]);
  });

  it("answers 404 and saves nothing when GitHub has no such file", async () => {
    const { app, token } = setup();
    stubGitHub(() => new Response("Not Found", { status: 404 }));

    const response = await request(app, token, "/api/skills/import", {
      method: "POST",
      body: { url: BLOB_LINK },
    });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: string }).error).toContain("no file");
    expect(await skillsOf(app, token)).toEqual([]);
  });

  it("answers 502 and saves nothing when GitHub cannot be reached", async () => {
    const { app, token } = setup();
    stubGitHub(() => new TypeError("fetch failed"));

    const response = await request(app, token, "/api/skills/import", {
      method: "POST",
      body: { url: BLOB_LINK },
    });
    expect(response.status).toBe(502);
    expect(await skillsOf(app, token)).toEqual([]);
  });

  it("refuses a redirect that lands off GitHub without requesting that host", async () => {
    const { app, token } = setup();
    const calls = stubGitHub(
      () => new Response(null, { status: 302, headers: { location: "https://evil.example/f.md" } }),
    );

    const response = await request(app, token, "/api/skills/import", {
      method: "POST",
      body: { url: BLOB_LINK },
    });
    expect(response.status).toBe(502);
    expect(await skillsOf(app, token)).toEqual([]);
    expect(calls).toEqual([RAW_OF_BLOB]);
    expect(calls.every((url) => new URL(url).hostname !== "evil.example")).toBe(true);
  });

  it("follows a redirect that stays on GitHub and saves the file it reaches", async () => {
    const { app, token } = setup();
    const moved = "https://raw.githubusercontent.com/acme/skills/abc123/frontend/SKILL.md";
    const calls = stubGitHub((url) =>
      url === RAW_OF_BLOB
        ? new Response(null, { status: 301, headers: { location: moved } })
        : new Response(FRONTEND_FILE, { status: 200 }),
    );

    const response = await request(app, token, "/api/skills/import", {
      method: "POST",
      body: { url: BLOB_LINK },
    });
    expect(response.status).toBe(200);
    expect(calls).toEqual([RAW_OF_BLOB, moved]);
  });

  it("refuses a source that is not a GitHub file when a skill is added", async () => {
    const { app, token } = setup();
    const response = await request(app, token, "/api/skills", {
      method: "POST",
      body: { name: "frontend", text: "Plain.", source: "javascript:alert(1)" },
    });
    expect(response.status).toBe(400);
    expect(await skillsOf(app, token)).toEqual([]);
  });
});

describe("GitHub skill links", () => {
  it("names a SKILL.md after its folder and any other file after its name", () => {
    expect(githubSkillLink(BLOB_LINK)).toMatchObject({ ok: true, value: { name: "frontend" } });
    expect(githubSkillLink("https://github.com/acme/skills/blob/main/caveman.md")).toMatchObject({
      ok: true,
      value: { name: "caveman" },
    });
  });

  it("does not throw on a malformed percent sequence in the path", () => {
    const parsed = githubSkillLink("https://github.com/acme/skills/blob/main/%E0%A4%A.md");
    expect(parsed.ok).toBe(true);
  });
});
