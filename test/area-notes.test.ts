import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import {
  AREA_NOTE_MIN_AGE_MS,
  areasOf,
  noteFindings,
  staleArea,
  type Area,
  type AreaNote,
} from "../src/orchestrator/area-notes.js";
import type { Plan, ResearchFinding } from "../src/orchestrator/types.js";
import { buildCodeMap } from "../src/repo/code-map.js";
import { SEARCH_QUESTIONS } from "../src/orchestrator/retrieval.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7437;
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
  vi.useRealTimers();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "zelio-area-notes-"));
  made.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { env: GIT_ENV });
  const write = (more: Record<string, string>) => {
    for (const [path, text] of Object.entries(more)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };
  git("init", "-q", "-b", "main");
  write(files);
  return { root, write };
}

const webFolder = {
  "src/web/a.tsx": "export const a = 1;\n",
  "src/web/b.tsx": "export const b = 2;\n",
  "src/web/c.tsx": "export const c = 3;\n",
  "src/lone.ts": "export const lone = 1;\n",
  "test/a.test.ts": "export {};\n",
  "test/b.test.ts": "export {};\n",
  "test/c.test.ts": "export {};\n",
};

const note = (over: Partial<AreaNote>): AreaNote => ({
  path: "src/web",
  hash: "old",
  head: "abcdef1234",
  note: "src/web holds the board's components; src/web/a.tsx:1 is the entry.",
  written_at: new Date().toISOString(),
  ...over,
});

describe("choosing which folder needs a note", () => {
  it("takes source folders with three files or more, never tests, keyed by their files", async () => {
    const { root, write } = repo(webFolder);
    const before = areasOf(await buildCodeMap(root));
    expect(before.map((area) => area.path)).toEqual(["src/web"]);

    write({ "src/web/b.tsx": "export const b = 20;\n" });
    const after = areasOf(await buildCodeMap(root));
    expect(after[0]?.hash).not.toBe(before[0]?.hash);
  });

  it("writes a missing note first, and rewrites a changed folder only once its note is old", () => {
    const areas: Area[] = [
      { path: "src/web", hash: "new", files: 5 },
      { path: "src/run", hash: "same", files: 4 },
    ];
    const now = Date.now();
    expect(staleArea(areas, [note({ path: "src/web" })], now)?.path).toBe("src/run");

    const young = [note({ path: "src/web" }), note({ path: "src/run", hash: "same" })];
    expect(staleArea(areas, young, now)).toBeNull();

    const old = new Date(now - AREA_NOTE_MIN_AGE_MS - 1).toISOString();
    const aged = [
      note({ path: "src/web", written_at: old }),
      note({ path: "src/run", hash: "same" }),
    ];
    expect(staleArea(areas, aged, now)?.path).toBe("src/web");
  });

  it("gives the draft the notes for the folders its search placed the change in, dated", () => {
    const where: ResearchFinding = {
      question: SEARCH_QUESTIONS.where,
      answer: "Searched for: board.\n- src/web/a.tsx (matches board)\n  src/web/a.tsx:1: export",
      error: null,
      durationMs: 1,
    };
    const [shown, ...rest] = noteFindings(where, [note({}), note({ path: "src/run" })]);
    expect(rest).toEqual([]);
    expect(shown?.question).toContain("What src/web is for");
    expect(shown?.question).toContain("at abcdef1");
    expect(shown?.question).toContain("may be out of date");
    expect(shown?.answer).toBe(note({}).note);
    expect(noteFindings(undefined, [note({})])).toEqual([]);
  });
});

describe("notes on the board", () => {
  it("hands the draft the note for the folder its search matched", async () => {
    const db = new ZelioDb(":memory:");
    db.saveAreaNote(note({}));
    const token = generateToken();
    const seen: (ResearchFinding[] | undefined)[] = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      search: async () => [
        {
          question: SEARCH_QUESTIONS.where,
          answer: "- src/web/a.tsx (matches board)",
          error: null,
          durationMs: 1,
        },
      ],
      plan: (async (...args: unknown[]) => {
        seen.push(args[11] as ResearchFinding[] | undefined);
        return { reply: "Drafted.", questions: [], cards: [] } satisfies Plan;
      }) as never,
    });

    const response = await app.request(`http://${HOST}/api/orchestrator/intent`, {
      method: "POST",
      headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
      body: JSON.stringify({ text: "change the board" }),
    });
    expect(response.status).toBe(200);
    expect(seen[0]?.map((finding) => finding.answer)).toEqual([
      "- src/web/a.tsx (matches board)",
      note({}).note,
    ]);
  });

  it("writes a folder's note while the board is idle", async () => {
    const { root } = repo(webFolder);
    const db = new ZelioDb(":memory:");
    const asked: Area[] = [];
    vi.useFakeTimers({ toFake: ["setInterval"] });
    createApp({
      db,
      token: generateToken(),
      port: PORT,
      repoRoot: root,
      mergePollMs: 0,
      researchEnabled: true,
      indexOnStart: true,
      areaNote: async (area) => {
        asked.push(area);
        return "src/web is the board UI.";
      },
    });

    vi.advanceTimersByTime(30_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(db.listAreaNotes()).toHaveLength(1), { timeout: 15_000 });

    expect(asked.map((area) => area.path)).toEqual(["src/web"]);
    const [written] = db.listAreaNotes();
    expect(written).toMatchObject({ path: "src/web", note: "src/web is the board UI." });
    expect(written?.head).toMatch(/^[0-9a-f]{40}$/);
  });
});
