import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { buildPrompt } from "../src/orchestrator/runtime.js";
import { buildIndex, renderBrief } from "../src/repo/index.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;

const roots: string[] = [];

function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "zelio-index-"));
  roots.push(root);
  mkdirSync(join(root, "src", "web"), { recursive: true });
  mkdirSync(join(root, "node_modules", "left-pad"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "sample",
      scripts: { test: "vitest run", build: "vite build" },
      dependencies: { hono: "4.0.0" },
      devDependencies: { vitest: "1.0.0" },
    }),
  );
  writeFileSync(join(root, "README.md"), "# Sample\n\nA tiny repo for a test.\n");
  writeFileSync(join(root, "src", "cli.ts"), "export const cli = 1;\n");
  writeFileSync(join(root, "src", "web", "app.tsx"), "export const app = 1;\n");
  writeFileSync(join(root, "node_modules", "left-pad", "index.js"), "\n");
  return root;
}

function makeGitRepo(): string {
  const root = makeRepo();
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
  git("init", "-q");
  git("config", "user.name", "zelio");
  git("config", "user.email", "zelio@example.invalid");
  git("add", ".");
  git("commit", "-qm", "init");
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("indexing the repo", () => {
  it("maps tracked files, scripts and the readme without a model", async () => {
    const index = await buildIndex(makeRepo());

    expect(index.file_count).toBe(4);
    expect(index.files.toSorted()).toEqual([
      "README.md",
      "package.json",
      "src/cli.ts",
      "src/web/app.tsx",
    ]);
    expect(index.package?.name).toBe("sample");
    expect(index.package?.scripts.test).toBe("vitest run");
    expect(index.package?.deps).toEqual(["hono", "vitest"]);
    expect(index.readme).toContain("# Sample");
    expect(index.indexed_at).toBeTruthy();
  });

  it("skips node_modules, so the map is the repo and not its dependencies", async () => {
    const index = await buildIndex(makeRepo());
    expect(index.files.some((file) => file.startsWith("node_modules"))).toBe(false);
  });

  it("names a git repo after its checkout, even from a subdirectory", async () => {
    const root = makeGitRepo();
    const index = await buildIndex(join(root, "src"));

    expect(index.name).toBe(basename(root));
  });

  it("falls back to the directory name outside a git repo", async () => {
    const root = makeRepo();
    const index = await buildIndex(root);

    expect(index.name).toBe(basename(root));
  });

  it("renders a brief the planner can work from in one turn", async () => {
    const brief = renderBrief(await buildIndex(makeRepo()));

    expect(brief).toContain('test="vitest run"');
    expect(brief).toContain("src:");
    expect(brief).toContain("src/cli.ts");
    expect(brief).toContain("A tiny repo for a test.");
    // Budget: the whole point is that it is cheaper than reading the repo.
    expect(brief.length).toBeLessThan(4000);
  });
});

describe("handing the index to the planner", () => {
  it("puts the brief in the prompt, after the transcript", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "search by title" }],
      "Files by directory:\n  src: src/cli.ts",
    );

    expect(prompt).toContain("search by title");
    expect(prompt).toContain("<repo-index>");
    expect(prompt).toContain("src/cli.ts");
    expect(prompt.indexOf("search by title")).toBeLessThan(prompt.indexOf("<repo-index>"));
  });

  it("still sends the bare message when there is no index", () => {
    expect(buildPrompt([{ role: "user", content: "hello" }], "   ")).toBe("hello");
  });
});

const status = (app: ReturnType<typeof createApp>, token: string) =>
  app.request(`http://${HOST}/api/repo`, { headers: { host: HOST, "x-zelio-token": token } });

describe("the repo endpoint", () => {
  it("reports the cached map and hands it to the planner", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const repoRoot = makeRepo();
    let brief = "";

    const app = createApp({
      db,
      token,
      port: PORT,
      index: () => buildIndex(repoRoot),
      plan: async (_messages, received) => {
        brief = received;
        return { reply: "ok", questions: [], cards: [] };
      },
    });

    const response = await app.request(`http://${HOST}/api/orchestrator/messages`, {
      method: "POST",
      headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
      body: JSON.stringify({ text: "speed things up" }),
    });
    expect(response.status).toBe(200);
    expect(brief).toContain("Files by directory");

    const body = (await (await status(app, token)).json()) as {
      name: string;
      indexing: boolean;
      index: { file_count: number; indexed_at: string } | null;
    };
    expect(body.name).toBe(basename(repoRoot));
    expect(body.indexing).toBe(false);
    expect(body.index?.file_count).toBe(4);
  });

  it("does not fail a plan when the index throws", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      index: async () => {
        throw new Error("git is missing");
      },
      plan: async () => ({ reply: "still here", questions: [], cards: [] }),
    });

    const response = await app.request(`http://${HOST}/api/orchestrator/messages`, {
      method: "POST",
      headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
      body: JSON.stringify({ text: "anything" }),
    });
    expect(response.status).toBe(200);
  });
});

describe("what the turn says while it waits", () => {
  /**
   * The map build is the one slow stretch the harness cannot report: it happens
   * before the planner process exists. On a first run that was a minute of
   * "Thinking" that looked like nothing at all.
   */
  it("announces the build instead of sitting on Thinking", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const repoRoot = makeGitRepo();

    const gate: { release?: () => void } = {};
    const parked = new Promise<void>((resolve) => {
      gate.release = resolve;
    });

    const app = createApp({
      db,
      token,
      port: PORT,
      index: async () => {
        await parked;
        return buildIndex(repoRoot);
      },
      plan: async () => ({ reply: "ok", questions: [], cards: [] }),
    });

    const stream = await app.request(`http://${HOST}/api/events?t=${encodeURIComponent(token)}`, {
      headers: { host: HOST },
    });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";

    const until = async (needle: string, from = 0): Promise<number> => {
      const deadline = Date.now() + 5000;
      for (;;) {
        const at = buffered.indexOf(needle, from);
        if (at >= 0) return at;
        if (Date.now() > deadline) throw new Error(`never saw ${needle}`);
        // oxlint-disable-next-line no-await-in-loop
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream closed before ${needle}`);
        buffered += decoder.decode(value, { stream: true });
      }
    };

    await until("event: hello");
    const turn = app.request(`http://${HOST}/api/orchestrator/messages`, {
      method: "POST",
      headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
      body: JSON.stringify({ text: "speed things up" }),
    });

    // The build is parked, so the only way this string can be on the wire is the
    // server saying it is building the map.
    const at = await until('"label":"Indexing the repo"');
    expect(buffered.slice(at, at + 160)).toContain('"tool":"index"');

    gate.release?.();
    expect((await turn).status).toBe(200);
    await reader.cancel();
  });
});
