import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentEvent, AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { pickRepoFolder, REPO_PICKER_SCRIPT } from "../src/server/repo-picker.js";
import { markTunnelRequest } from "../src/server/principal.js";

const nativePicker = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  return {
    ...original,
    execFile: Object.assign(
      (...args: unknown[]) =>
        args[0] === "/usr/bin/osascript"
          ? nativePicker(...args)
          : Reflect.apply(original.execFile, original, args),
      {
        [promisify.custom]: promisify(original.execFile),
      },
    ),
  };
});

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

async function* idleEvents() {
  yield { type: "settled" as const };
  yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
}

/** A run that starts and settles immediately, so HTTP tests never spawn an agent. */
function idleRuntime(): AgentRuntime {
  return {
    spawn() {
      const events: AsyncGenerator<AgentEvent> = idleEvents();
      return { aborted: false, abort() {}, events };
    },
  };
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/** A git repo at `dir` (created if missing) with one commit on main. */
function gitRepoAt(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

function gitRepo(): string {
  return gitRepoAt(join(tempDir("zelio-repos-"), "home"));
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function waitForRun(db: ZelioDb, ticketId: string) {
  return vi.waitFor(
    () => {
      const run = db.latestAgentRun(ticketId);
      if (!run || run.state === "running") {
        throw new Error(`run for ${ticketId} never settled`);
      }
      return run;
    },
    { timeout: 15_000, interval: 10 },
  );
}

function setup(
  home: string,
  registryFile?: string,
  repoPicker?: { available: boolean; pick: () => Promise<string | null> },
) {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: home,
    runtime: idleRuntime(),
    repoPicker,
    ...(registryFile ? { repoRegistryFile: registryFile } : {}),
  });
  return { db, token, app };
}

function call(app: ReturnType<typeof createApp>, path: string, token?: string) {
  return app.request(`http://${HOST}${path}`, {
    headers: {
      host: HOST,
      origin: ORIGIN,
      ...(token ? { "x-zelio-token": token } : {}),
    },
  });
}

function post(app: ReturnType<typeof createApp>, path: string, token: string, body?: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
      "x-zelio-token": token,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function remove(app: ReturnType<typeof createApp>, path: string, token: string) {
  return app.request(`http://${HOST}${path}`, {
    method: "DELETE",
    headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
  });
}

/** A ticket that has passed the spec gate and is waiting for a slot. */
function queued(db: ZelioDb, repo: string | null = null) {
  const ticket = db.createTicket({
    title: "Add email digests",
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    likely_files: ["src/digest/"],
    repo,
  });
  db.confirmTicket(ticket.id);
  return db.transition(ticket.id, "queued", { profile: "developer" });
}

/** A registry file that says a board is running for `root` right now. */
function registryWith(root: string): string {
  const file = join(tempDir("zelio-registry-"), "boards.json");
  writeFileSync(
    file,
    JSON.stringify({
      boards: [{ root, port: 7499, pid: process.pid, updatedAt: new Date().toISOString() }],
    }),
  );
  return file;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("repository folder picker", () => {
  it.each(["/work/My repo's folder/\n", "\n"])(
    "runs the native folder dialog and decodes %j",
    async (stdout) => {
      nativePicker.mockImplementation((_file, _args, _options, callback) => callback(null, stdout));
      expect(await pickRepoFolder()).toBe(stdout.slice(0, -1) || null);
      expect(nativePicker).toHaveBeenLastCalledWith(
        "/usr/bin/osascript",
        ["-e", REPO_PICKER_SCRIPT],
        { encoding: "utf8" },
        expect.any(Function),
      );
      expect(REPO_PICKER_SCRIPT).toContain("choose folder");
      expect(REPO_PICKER_SCRIPT).toContain("on error number -128");
    },
  );

  it("reports native execution failures", async () => {
    nativePicker.mockImplementation((_file, _args, _options, callback) =>
      callback(new Error("osascript failed"), ""),
    );
    await expect(pickRepoFolder()).rejects.toThrow("Could not open");
  });

  it.each(["darwin", "linux", "win32"] as const)(
    "advertises picker availability for %s",
    async (platform) => {
      vi.spyOn(process, "platform", "get").mockReturnValue(platform);
      const { app, token } = setup(gitRepo());
      expect(await (await call(app, "/api/repos", token)).json()).toHaveProperty(
        "folderPicker",
        platform === "darwin",
      );
      if (platform !== "darwin")
        expect((await post(app, "/api/repos/pick-folder", token)).status).toBe(400);
    },
  );

  it("selects a worktree root and persists it through the existing add endpoint", async () => {
    const home = gitRepo();
    const source = gitRepoAt(join(tempDir("zelio-picker-source-"), "source"));
    const selected = join(tempDir("zelio-picker-worktree-"), "chosen");
    gitIn(source, "worktree", "add", "-b", "chosen", selected);
    const dbFile = join(tempDir("zelio-picker-db-"), "board.db");
    const db = new ZelioDb(dbFile);
    const token = generateToken();
    const pick = vi.fn(async () => selected);
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: home,
      repoPicker: { available: true, pick },
    });
    const response = await post(app, "/api/repos/pick-folder", token);
    expect(response.status).toBe(200);
    expect(db.listRepos()).toEqual([]);
    expect((await post(app, "/api/repos", token, await response.json())).status).toBe(201);
    expect(pick).toHaveBeenCalledOnce();
    const stored = db.listRepos();
    db.close();
    const reopened = new ZelioDb(dbFile);
    expect(reopened.listRepos()).toEqual(stored);
    expect(stored[0]?.name).toBe("chosen");
    reopened.close();
  });

  it("cancels without changing storage and reports picker failures", async () => {
    const pick = vi.fn<() => Promise<string | null>>().mockResolvedValue(null);
    const { app, token, db } = setup(gitRepo(), undefined, { available: true, pick });
    expect(await (await post(app, "/api/repos/pick-folder", token)).json()).toEqual({ path: null });
    expect(db.listRepos()).toEqual([]);
    pick.mockRejectedValueOnce(new Error("failed"));
    const failed = await post(app, "/api/repos/pick-folder", token);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toHaveProperty(
      "error",
      "Could not open the folder picker. Please try again.",
    );
    expect(db.listRepos()).toEqual([]);
  });

  it("never opens a dialog for unauthenticated, cross-origin or tunnel callers", async () => {
    const pick = vi.fn(async () => null);
    const { app, token } = setup(gitRepo(), undefined, { available: true, pick });
    const url = `http://${HOST}/api/repos/pick-folder`;
    for (const headers of [
      { host: HOST, origin: ORIGIN },
      { host: HOST, origin: "https://evil.invalid", "x-zelio-token": token },
    ] as Record<string, string>[]) {
      expect((await app.request(url, { method: "POST", headers })).status).toBeGreaterThanOrEqual(
        400,
      );
    }
    const request = markTunnelRequest(new Request(url, { method: "POST" }), {
      kind: "tunnel",
      boardId: "test",
    });
    expect((await app.fetch(request)).status).toBe(403);
    expect(pick).not.toHaveBeenCalled();
  });
});

describe("attaching repositories", () => {
  it("adds a git repo and lists it under its folder name", async () => {
    const home = gitRepo();
    const { db, app, token } = setup(home);
    const added = gitRepoAt(join(tempDir("zelio-added-"), "billing-api"));

    const created = await post(app, "/api/repos", token, { path: added });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { repo: { name: string; root: string } };
    expect(body.repo.name).toBe("billing-api");
    expect(body.repo.root).toBe(
      join(execFileSync("realpath", [added], { encoding: "utf8" }).trim()),
    );

    const listed = await call(app, "/api/repos", token);
    expect(listed.status).toBe(200);
    const list = (await listed.json()) as {
      home: { name: string; root: string };
      repos: { name: string }[];
    };
    expect(list.home.name).toBe(home.split("/").pop());
    expect(list.repos.map((repo) => repo.name)).toEqual(["billing-api"]);
    expect(db.listRepos().map((repo) => repo.root)).toEqual([body.repo.root]);
  });

  it("refuses a folder that is not a git repository", async () => {
    const { app, token } = setup(gitRepo());
    const plain = tempDir("zelio-plain-");

    const res = await post(app, "/api/repos", token, { path: plain });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/not a git repository/);
  });

  it("refuses a subfolder of a repository, which is not its top level", async () => {
    const { app, token } = setup(gitRepo());
    const other = gitRepoAt(join(tempDir("zelio-nested-"), "repo"));
    const sub = join(other, "src");
    mkdirSync(sub);

    const res = await post(app, "/api/repos", token, { path: sub });
    expect(res.status).toBe(400);
  });

  it("refuses the home repo itself, a duplicate, and a name already in use", async () => {
    const home = gitRepo();
    const { app, token } = setup(home);

    const self = await post(app, "/api/repos", token, { path: home });
    expect(self.status).toBe(409);

    const added = gitRepoAt(join(tempDir("zelio-dup-"), "web"));
    expect((await post(app, "/api/repos", token, { path: added })).status).toBe(201);
    const again = await post(app, "/api/repos", token, { path: added });
    expect(again.status).toBe(409);

    // A different folder that is also called "web" would be two repos on one name.
    const sameName = gitRepoAt(join(tempDir("zelio-clash-"), "web"));
    const clash = await post(app, "/api/repos", token, { path: sameName });
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as { error: string }).error).toMatch(/already attached/);
  });

  it("refuses a folder whose board is running in the machine registry", async () => {
    const home = gitRepo();
    const added = gitRepoAt(join(tempDir("zelio-busy-"), "busy"));
    const { app, token } = setup(home, registryWith(added));

    const res = await post(app, "/api/repos", token, { path: added });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/board running/);
  });
});

describe("tickets in an added repo", () => {
  it("creates the worktree and branch inside the added repo, not the home repo", async () => {
    const home = gitRepo();
    const added = gitRepoAt(join(tempDir("zelio-work-"), "payments"));
    const { db, app, token } = setup(home);
    const created = await post(app, "/api/repos", token, { path: added });
    expect(created.status).toBe(201);

    const ticket = queued(db, "payments");
    const res = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(res.status).toBe(200);
    await waitForRun(db, ticket.id);

    const branch = db.getTicket(ticket.id)?.branch ?? "";
    expect(branch).not.toBe("");
    expect(existsSync(join(added, ".zelio", "worktrees", ticket.id, ".git"))).toBe(true);
    expect(existsSync(join(home, ".zelio", "worktrees", ticket.id))).toBe(false);
    expect(gitIn(added, "branch", "--list", branch)).toContain(branch);
    expect(gitIn(home, "branch", "--list", branch)).toBe("");
  }, 60_000);

  it("refuses a start once its repo has been removed", async () => {
    const home = gitRepo();
    const added = gitRepoAt(join(tempDir("zelio-gone-"), "ledger"));
    const { db, app, token } = setup(home);
    await post(app, "/api/repos", token, { path: added });
    const ticket = queued(db, "ledger");
    expect((await remove(app, "/api/repos/ledger", token)).status).toBe(200);

    const res = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/was removed/);
  });
});

describe("removing a repository", () => {
  it("answers 404 for a repository that is not attached", async () => {
    const { app, token } = setup(gitRepo());
    expect((await remove(app, "/api/repos/nothing", token)).status).toBe(404);
  });

  it("refuses while one of its tickets is in progress", async () => {
    const home = gitRepo();
    const added = gitRepoAt(join(tempDir("zelio-busy-ticket-"), "ops"));
    const { db, app, token } = setup(home);
    await post(app, "/api/repos", token, { path: added });
    const ticket = queued(db, "ops");
    db.transition(ticket.id, "in_progress");

    const res = await remove(app, "/api/repos/ops", token);
    expect(res.status).toBe(409);
    expect(db.listRepos().map((repo) => repo.name)).toEqual(["ops"]);
    expect(db.getTicket(ticket.id)?.archived_at ?? null).toBeNull();
  });

  it("archives its tickets and detaches it otherwise", async () => {
    const home = gitRepo();
    const added = gitRepoAt(join(tempDir("zelio-archive-"), "search"));
    const { db, app, token } = setup(home);
    await post(app, "/api/repos", token, { path: added });
    const inRepo = db.createTicket({ title: "Index the docs", repo: "search" });
    const onHome = db.createTicket({ title: "Home work" });

    const res = await remove(app, "/api/repos/search", token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ removed: "search", archived: 1 });
    expect(db.listRepos()).toEqual([]);
    expect(db.getTicket(inRepo.id)?.archived_at).toBeTruthy();
    expect(db.getTicket(onHome.id)?.archived_at ?? null).toBeNull();
  });
});

describe("database", () => {
  it("round-trips a ticket's repo, with null meaning the home repo", () => {
    const db = new ZelioDb(":memory:");
    db.addRepo({ name: "api", root: "/tmp/api-root" });
    const inRepo = db.createTicket({ title: "In the api", repo: "api" });
    const home = db.createTicket({ title: "At home" });

    expect(db.getTicket(inRepo.id)?.repo).toBe("api");
    expect(db.getTicket(home.id)?.repo).toBeNull();
  });

  it("opens a database created before the repo column existed", () => {
    const dir = tempDir("zelio-old-db-");
    const file = join(dir, "zelio.db");
    const first = new ZelioDb(file);
    const ticket = first.createTicket({ title: "Keep me" });
    first.close();

    // Simulate an older schema: no repo column and no project_repos table.
    const raw = new DatabaseSync(file);
    raw.exec("ALTER TABLE tickets DROP COLUMN repo");
    raw.exec("DROP TABLE project_repos");
    raw.close();

    const reopened = new ZelioDb(file);
    expect(reopened.getTicket(ticket.id)?.title).toBe("Keep me");
    expect(reopened.getTicket(ticket.id)?.repo).toBeNull();
    expect(reopened.listRepos()).toEqual([]);
    reopened.close();
  });
});
