import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";
import { ensureWorktree } from "../src/run/worktree.js";
import { createApp } from "../src/server/app.js";
import { generateToken, loadOrCreateToken } from "../src/server/auth.js";
import { markTunnelRequest } from "../src/server/principal.js";
import { memorySetupStore } from "../src/setup/config.js";
import * as harnesses from "../src/run/harnesses.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

async function* idleEvents() {
  yield { type: "settled" as const };
  yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
}

/** A run that starts and settles immediately, so HTTP tests never spawn pi. */
function idleRuntime(): AgentRuntime {
  return {
    spawn() {
      return { aborted: false, abort() {}, events: idleEvents() };
    },
  };
}

/**
 * A run that holds its ticket token and waits, so a test can delete the ticket
 * while the process is still live and then try the token it was given.
 */
function gatedRuntime() {
  let release: (() => void) | undefined;
  let aborted = false;
  let env: Record<string, string> = {};

  const runtime: AgentRuntime = {
    spawn(_cwd, _prompt, options: AgentSpawnOptions = {}) {
      env = options.env ?? {};
      return {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
          release?.();
        },
        events: (async function* (): AsyncGenerator<AgentEvent> {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          yield { type: "exit", code: null, stderr: "", timedOut: false };
        })(),
      };
    },
  };

  return {
    runtime,
    env: () => env,
    ready: () => typeof release === "function",
    aborted: () => aborted,
  };
}

function setup(repoRoot?: string, maxAttempts?: number) {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot,
    runtime: idleRuntime(),
    ...(maxAttempts === undefined ? {} : { retryPolicy: { maxAttempts } }),
  });
  return { db, token, app };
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

function gitRepo(): string {
  const dir = tempDir("zelio-start-");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}

function gitBranch(path: string): string {
  return execFileSync("git", ["-C", path, "branch", "--show-current"], {
    encoding: "utf8",
  }).trim();
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, encoding: "utf8" });
}

function repoWithOrigin(): { root: string; origin: string } {
  const root = gitRepo();
  const origin = tempDir("zelio-origin-");
  gitIn(origin, "init", "-q", "--bare");
  gitIn(root, "remote", "add", "origin", origin);
  gitIn(root, "push", "-q", "-u", "origin", "main");
  return { root, origin };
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

/** A ticket that has passed the spec gate and is waiting for a slot. */
function queued(db: ZelioDb, title = "Add email digests") {
  const ticket = db.createTicket({
    title,
    goal: "One digest per thread per day",
    out_of_scope: "Per-user frequency",
    acceptance: "3 comments produce 1 digest with 3 rows",
    likely_files: ["src/digest/"],
  });
  db.confirmTicket(ticket.id);
  return db.transition(ticket.id, "queued", { profile: "developer" });
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function call(
  app: ReturnType<typeof createApp>,
  path: string,
  token?: string,
  headers: Record<string, string> = {},
) {
  return app.request(`http://${HOST}${path}`, {
    headers: {
      host: HOST,
      origin: ORIGIN,
      ...(token ? { "x-zelio-token": token } : {}),
      ...headers,
    },
  });
}

/** Mutations carry no origin-sensitive header of their own, so set it here. */
function post(
  app: ReturnType<typeof createApp>,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
      ...(token ? { "x-zelio-token": token } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** A delete carries the token and origin, and no body of its own. */
function remove(app: ReturnType<typeof createApp>, path: string, token?: string) {
  return app.request(`http://${HOST}${path}`, {
    method: "DELETE",
    headers: {
      host: HOST,
      origin: ORIGIN,
      ...(token ? { "x-zelio-token": token } : {}),
    },
  });
}

describe("hidden harness models", () => {
  it("persists hidden model choices and filters model discovery", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      runtime: idleRuntime(),
      listModels: async () => ({ models: ["visible", "hidden"], error: null }),
    });
    const save = await app.request(`http://${HOST}/api/settings`, {
      method: "PUT",
      headers: {
        host: HOST,
        origin: ORIGIN,
        "content-type": "application/json",
        "x-zelio-token": token,
      },
      body: JSON.stringify({ hiddenModels: { claude: ["hidden"] } }),
    });
    expect(save.status).toBe(200);
    const modelResponse = await call(app, "/api/agent-models?harness=claude", token);
    const models = await modelResponse.json();
    expect(models.models).toEqual(["visible"]);
    const allModelsResponse = await call(
      app,
      "/api/agent-models?harness=claude&includeHidden=true",
      token,
    );
    const allModels = await allModelsResponse.json();
    expect(allModels.models).toEqual(["visible", "hidden"]);
    expect(allModels.hiddenModels).toEqual(["hidden"]);
    expect(db.getBoardSettings().hiddenModels).toEqual({ claude: ["hidden"] });
    db.close();
  });
});

describe("local server guard", () => {
  it("guards settings, setup and providers before reads or side effects", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const store = memorySetupStore({ harness: "pi" });
    const app = createApp({ db, token, port: PORT, setup: store, runtime: idleRuntime() });
    const reads = [vi.spyOn(db, "getBoardSettings"), vi.spyOn(store, "read")];
    const writes = [vi.spyOn(db, "setBoardSettings"), vi.spyOn(store, "save")];
    const detect = vi.spyOn(harnesses, "detectHarnesses").mockResolvedValue([]);
    const install = vi.spyOn(harnesses, "installHarness").mockResolvedValue();
    const auth = vi
      .spyOn(harnesses, "checkHarnessAuth")
      .mockResolvedValue({ ok: false, message: "not signed in" });
    const piAuth = vi
      .spyOn(harnesses, "checkPiModelAuth")
      .mockResolvedValue({ ok: false, message: "not signed in" });
    const routes = [
      ["GET", "/api/settings", undefined],
      ["GET", "/api/setup", undefined],
      ["GET", "/api/providers", undefined],
      ["POST", "/api/providers/pi/install", undefined],
      ["PUT", "/api/settings", { maxAgents: 3 }],
    ] as const;
    const request = (
      method: string,
      path: string,
      body: unknown,
      headers: Record<string, string>,
    ) =>
      new Request(`http://${HOST}${path}`, {
        method,
        headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    try {
      for (const [method, path, body] of routes) {
        for (const [headers, status] of [
          [{}, 401],
          [{ "x-zelio-token": `${token}x` }, 401],
          [{ "x-zelio-token": token, host: "attacker.example" }, 403],
          [{ "x-zelio-token": token, origin: "https://evil.example" }, 403],
        ] as Array<[Record<string, string>, number]>) {
          expect(
            (await app.fetch(request(method, path, body, headers))).status,
            `${method} ${path}`,
          ).toBe(status);
        }
        const tunnel = markTunnelRequest(request(method, path, body, {}), {
          kind: "tunnel",
          boardId: "board",
        });
        expect((await app.fetch(tunnel)).status, `tunnel ${method} ${path}`).toBe(403);
      }
      for (const spy of [...reads, ...writes, detect, install, auth, piAuth])
        expect(spy).not.toHaveBeenCalled();
      expect((await call(app, "/api/health")).status).toBe(200);
      const tunnelRead = markTunnelRequest(request("GET", "/api/tickets", undefined, {}), {
        kind: "tunnel",
        boardId: "board",
      });
      expect((await app.fetch(tunnelRead)).status).toBe(200);

      for (const [method, path, body] of routes) {
        const response = await app.fetch(request(method, path, body, { "x-zelio-token": token }));
        expect(response.status, `${method} ${path}`).toBe(200);
        if (path.endsWith("/install")) expect(await response.json()).toEqual({ installed: true });
      }
      expect(detect).toHaveBeenCalledOnce();
      expect(install).toHaveBeenCalledWith("pi");
      expect(db.getBoardSettings().maxAgents).toBe(3);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("refuses a request with no token", async () => {
    const { app } = setup();
    const response = await call(app, "/api/tickets");
    expect(response.status).toBe(401);
  });

  it("refuses a wrong token", async () => {
    const { app, token } = setup();
    const response = await call(app, "/api/tickets", `${token}x`);
    expect(response.status).toBe(401);
  });

  it("refuses a foreign origin so no web page can drive the agent", async () => {
    const { app, token } = setup();
    const response = await call(app, "/api/tickets", token, { origin: "https://evil.example" });
    expect(response.status).toBe(403);
  });

  it("refuses a foreign host so DNS rebinding doesn't reach it", async () => {
    const { app, token } = setup();
    const response = await call(app, "/api/tickets", token, { host: "attacker.example" });
    expect(response.status).toBe(403);
  });

  it("answers /api/version with the CLI package version beside the existing fields", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      build: "abc123",
      cliVersion: "0.4.2",
    });
    const response = await app.request(`http://${HOST}/api/version`, {
      headers: { host: HOST, "x-zelio-token": token },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      version: "1",
      protocol: 1,
      build: "abc123",
      cliVersion: "0.4.2",
    });
    db.close();
  });

  it("serves the board with a good token and no origin (a programmatic client)", async () => {
    const { app, token } = setup();
    const response = await app.request(`http://${HOST}/api/tickets`, {
      headers: { host: HOST, "x-zelio-token": token },
    });
    expect(response.status).toBe(200);
  });
  it("serves the board document without a token so a reload isn't a 401 wall", async () => {
    const webRoot = mkdtempSync(join(tmpdir(), "zelio-web-"));
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>zelio</title>");
    const db = new ZelioDb(":memory:");
    const app = createApp({ db, token: generateToken(), port: PORT, webRoot });

    const page = await call(app, "/");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("zelio");

    // The document is public; the data behind it is not.
    const api = await call(app, "/api/tickets");
    expect(api.status).toBe(401);

    rmSync(webRoot, { recursive: true, force: true });
  });
});

describe("the ticket worktree command", () => {
  it("answers a cd that lands in the checkout, and refuses what a person should not get", async () => {
    // A path with a space and an apostrophe: the quoting has to survive a shell.
    const root = join(tempDir("zelio-worktree-"), "Zelio's repo");
    mkdirSync(root);
    gitIn(root, "init", "-q", "-b", "main");
    writeFileSync(join(root, "README.md"), "a repo\n");
    gitIn(root, "add", ".");
    gitIn(root, "commit", "-qm", "init");
    const db = new ZelioDb(":memory:");
    const created = queued(db);
    const worktree = await ensureWorktree(root, created.id, created.title);
    db.setBranch(created.id, worktree.branch);
    const notStarted = queued(db, "Never started");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, repoRoot: root, runtime: idleRuntime() });

    const found = await call(app, `/api/tickets/${created.id}/worktree`, token);
    expect(found.status).toBe(200);
    const body = (await found.json()) as { path: string; branch: string; command: string };
    expect(body.path).toBe(worktree.path);
    expect(body.branch).toBe(worktree.branch);
    expect(body.command.startsWith("cd '")).toBe(true);
    // The copied line, run in a shell, must end up in the checkout.
    const landed = execFileSync("/bin/sh", ["-c", `${body.command} && pwd`], {
      encoding: "utf8",
    }).trim();
    expect(landed).toBe(worktree.path);

    const absent = await call(app, `/api/tickets/${notStarted.id}/worktree`, token);
    expect(absent.status).toBe(409);
    expect(await absent.json()).toEqual({ error: "ticket checkout is missing" });
    expect((await call(app, "/api/tickets/T-nope/worktree", token)).status).toBe(404);

    const tunnel = markTunnelRequest(
      new Request(`http://${HOST}/api/tickets/${created.id}/worktree`, { headers: { host: HOST } }),
      { kind: "tunnel", boardId: "board" },
    );
    expect((await app.fetch(tunnel)).status).toBe(403);
  });
});

describe("pull request checks", () => {
  it("lists the checks in Review and starts one fix run per failing check, refusing the rest", async () => {
    const root = gitRepo();
    const db = new ZelioDb(":memory:");
    const created = queued(db);
    const worktree = await ensureWorktree(root, created.id, created.title);
    db.setBranch(created.id, worktree.branch);
    db.transition(created.id, "in_progress");
    db.transition(created.id, "review");
    const prUrl = "https://github.com/example/repo/pull/42";
    db.setPullRequest(created.id, prUrl);
    const unreadableFlag = join(worktree.path, ".fake-checks-unreadable");
    const ghCommand = join(root, "fake-gh");
    writeFileSync(
      ghCommand,
      `#!/bin/sh
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  printf '%s\\n' '{"state":"OPEN","mergedAt":"","url":"${prUrl}","headRefOid":"abc1234","headRefName":"${worktree.branch}","baseRefName":"main","mergeable":"MERGEABLE","mergeStateStatus":"UNSTABLE"}'
elif [ "$1" = "pr" ] && [ "$2" = "checks" ]; then
  if [ -f ${JSON.stringify(unreadableFlag)} ]; then echo 'no network' >&2; exit 1; fi
  printf '%s\\n' '[{"name":"lint","state":"SUCCESS","bucket":"pass","link":""},{"name":"unit","state":"FAILURE","bucket":"fail","link":"https://ci.example/unit"},{"name":"e2e","state":"IN_PROGRESS","bucket":"pending","link":""}]'
  exit 1
else
  exit 4
fi
`,
    );
    chmodSync(ghCommand, 0o755);
    const prompts: string[] = [];
    const base = idleRuntime();
    const runtime: AgentRuntime = {
      ...base,
      spawn(cwd: string, prompt: string, options?: AgentSpawnOptions) {
        prompts.push(prompt);
        return base.spawn(cwd, prompt, options);
      },
    };
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: root,
      ghCommand,
      mergePollMs: 0,
      runtime,
    });

    const listed = await call(app, `/api/tickets/${created.id}/checks`, token);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      checks: [
        { name: "lint", state: "passing", link: null },
        { name: "unit", state: "failing", link: "https://ci.example/unit" },
        { name: "e2e", state: "pending", link: null },
      ],
    });

    const passing = await post(app, `/api/tickets/${created.id}/checks/fix`, token, {
      name: "lint",
    });
    expect(passing.status).toBe(409);
    expect((await passing.json()).error).toBe("check lint is passing, not failing");
    const missing = await post(app, `/api/tickets/${created.id}/checks/fix`, token, {
      name: "nope",
    });
    expect(missing.status).toBe(409);
    expect(prompts).toHaveLength(0);

    writeFileSync(unreadableFlag, "unreadable");
    const unreadable = await call(app, `/api/tickets/${created.id}/checks`, token);
    expect(unreadable.status).toBe(502);
    expect(await unreadable.json()).toMatchObject({ error: "could not read GitHub checks" });
    const unreadableFix = await post(app, `/api/tickets/${created.id}/checks/fix`, token, {
      name: "unit",
    });
    expect(unreadableFix.status).toBe(502);
    rmSync(unreadableFlag);
    expect(prompts).toHaveLength(0);

    const fix = await post(app, `/api/tickets/${created.id}/checks/fix`, token, { name: "unit" });
    expect(fix.status).toBe(202);
    expect(db.getTicket(created.id)?.state).toBe("in_progress");
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toContain('"unit"');
    expect(prompts[0]).toContain("flaky");

    // The card is In Progress now, so a second fix is refused and starts nothing.
    const again = await post(app, `/api/tickets/${created.id}/checks/fix`, token, { name: "unit" });
    expect(again.status).toBe(409);
    expect(prompts).toHaveLength(1);

    // A ticket that is not in Review never reads or fixes checks.
    const notReview = queued(db);
    db.setPullRequest(notReview.id, prUrl);
    const refused = await post(app, `/api/tickets/${notReview.id}/checks/fix`, token, {
      name: "unit",
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toBe("ticket is queued");
    expect(prompts).toHaveLength(1);

    // Let the fix run finish its own work before afterEach removes the repository.
    await waitForRun(db, created.id);
  });
});

describe("pull request merging", () => {
  it("offers allowed methods, rejects a stale head, and completes only after GitHub confirms merge", async () => {
    const root = gitRepo();
    const db = new ZelioDb(":memory:");
    const created = queued(db);
    const worktree = await ensureWorktree(root, created.id, created.title);
    db.setBranch(created.id, worktree.branch);
    db.transition(created.id, "in_progress");
    db.transition(created.id, "review");
    const prUrl = "https://github.com/example/repo/pull/42";
    db.setPullRequest(created.id, prUrl);
    const mergedFlag = join(worktree.path, ".fake-merged");
    const attemptedFlag = join(worktree.path, ".fake-attempted");
    const blockedFlag = join(worktree.path, ".fake-blocked");
    const conflictFlag = join(worktree.path, ".fake-conflict");
    const wrongBranchFlag = join(worktree.path, ".fake-wrong-branch");
    const ghCommand = join(root, "fake-gh");
    writeFileSync(
      ghCommand,
      `#!/bin/sh
if [ "$1" = "api" ]; then
  printf '%s\\n' '{"allow_merge_commit":true,"allow_squash_merge":true,"allow_rebase_merge":false}'
elif [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  state=OPEN; mergedAt=""; mergeStateStatus=CLEAN; headRefName=${JSON.stringify(worktree.branch)}
  if [ -f ${JSON.stringify(mergedFlag)} ]; then state=MERGED; mergedAt=2026-11-10T12:00:00Z; fi
  mergeable=MERGEABLE
  if [ -f ${JSON.stringify(blockedFlag)} ]; then mergeStateStatus=BLOCKED; fi
  if [ -f ${JSON.stringify(conflictFlag)} ]; then mergeable=CONFLICTING; mergeStateStatus=DIRTY; fi
  if [ -f ${JSON.stringify(wrongBranchFlag)} ]; then headRefName=someone-elses-branch; fi
  printf '{"state":"%s","mergedAt":"%s","url":"%s","headRefOid":"abc1234","headRefName":"%s","baseRefName":"main","mergeable":"%s","mergeStateStatus":"%s"}\\n' "$state" "$mergedAt" ${JSON.stringify(prUrl)} "$headRefName" "$mergeable" "$mergeStateStatus"
elif [ "$1" = "pr" ] && [ "$2" = "merge" ]; then
  touch ${JSON.stringify(attemptedFlag)}
  if [ "$5" != "--match-head-commit" ] || [ "$6" != "abc1234" ]; then exit 3; fi
  if [ "$4" = "--merge" ]; then exit 0; fi
  if [ "$4" != "--squash" ]; then exit 3; fi
  touch ${JSON.stringify(mergedFlag)}
else
  exit 4
fi
`,
    );
    chmodSync(ghCommand, 0o755);
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      repoRoot: root,
      ghCommand,
      mergePollMs: 0,
      runtime: idleRuntime(),
    });
    const options = await call(app, `/api/tickets/${created.id}/merge`, token);
    expect(options.status).toBe(200);
    expect(await options.json()).toMatchObject({
      ready: true,
      methods: ["merge", "squash"],
      defaultMethod: "squash",
      headSha: "abc1234",
    });

    writeFileSync(wrongBranchFlag, "wrong branch");
    const wrongBranch = await call(app, `/api/tickets/${created.id}/merge`, token);
    expect(wrongBranch.status).toBe(409);
    expect(await wrongBranch.json()).toMatchObject({
      error: "linked pull request does not match the ticket branch",
    });
    expect(existsSync(attemptedFlag)).toBe(false);
    rmSync(wrongBranchFlag);

    writeFileSync(blockedFlag, "blocked");
    const blockedOptions = await call(app, `/api/tickets/${created.id}/merge`, token);
    expect(await blockedOptions.json()).toMatchObject({
      ready: true,
      reason: null,
      checksWarning: "Checks (or required reviews) are not passing",
    });
    writeFileSync(conflictFlag, "conflict");
    const conflict = await post(app, `/api/tickets/${created.id}/merge`, token, {
      method: "squash",
      headSha: "abc1234",
    });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error).toBe("Resolve merge conflicts before merging");
    expect(existsSync(attemptedFlag)).toBe(false);
    rmSync(conflictFlag);

    // The normal successful merge below exercises BLOCKED end to end.

    const stale = await post(app, `/api/tickets/${created.id}/merge`, token, {
      method: "squash",
      headSha: "deadbee",
    });
    expect(stale.status).toBe(409);
    expect(existsSync(mergedFlag)).toBe(false);
    expect(db.getTicket(created.id)?.state).toBe("review");

    const forbiddenMethod = await post(app, `/api/tickets/${created.id}/merge`, token, {
      method: "rebase",
      headSha: "abc1234",
    });
    expect(forbiddenMethod.status).toBe(409);
    expect(existsSync(attemptedFlag)).toBe(false);

    const noConfirmation = await post(app, `/api/tickets/${created.id}/merge`, token, {
      method: "merge",
      headSha: "abc1234",
    });
    expect(noConfirmation.status).toBe(409);
    expect((await noConfirmation.json()).error).toContain("did not confirm");
    expect(existsSync(mergedFlag)).toBe(false);
    expect(db.getTicket(created.id)?.state).toBe("review");

    const merged = await post(app, `/api/tickets/${created.id}/merge`, token, {
      method: "squash",
      headSha: "abc1234",
    });
    expect(merged.status).toBe(200);
    expect(await merged.json()).toMatchObject({ merged: true, headSha: "abc1234" });
    expect(db.getTicket(created.id)?.state).toBe("done");
    expect(
      db.listComments(created.id).some((comment) => comment.text.includes("Pull request merged")),
    ).toBe(true);
    expect(existsSync(worktree.path)).toBe(false);
  });
});

// A per-launch token invalidated every open tab on restart, and the token is
// stripped from the URL after the first load, so there was no way back.
describe("token on disk", () => {
  it("survives a restart and stays owner-only", () => {
    const dir = mkdtempSync(join(tmpdir(), "zelio-token-"));

    const first = loadOrCreateToken(dir);
    const second = loadOrCreateToken(dir);

    expect(second).toBe(first);
    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(statSync(join(dir, "token")).mode & 0o777).toBe(0o600);

    rmSync(dir, { recursive: true, force: true });
  });
});

describe("tickets over HTTP", () => {
  let ctx: ReturnType<typeof setup>;

  beforeEach(() => {
    ctx = setup();
  });

  it("creates a proposed card and keeps it off the board's todo column until confirmed", async () => {
    const created = await post(ctx.app, "/api/tickets", ctx.token);
    // POST without a body is refused rather than creating an empty card.
    expect(created.status).toBe(400);

    const response = await post(ctx.app, "/api/tickets", ctx.token, { title: "Add email digests" });

    expect(response.status).toBe(201);
    const body = (await response.json()) as { ticket: { state: string; title: string } };
    expect(body.ticket.state).toBe("proposed");
    expect(body.ticket.title).toBe("Add email digests");
  });

  it("refuses to confirm a card whose spec isn't checkable", async () => {
    const ticket = ctx.db.createTicket({ title: "Add email digests" });
    const response = await post(ctx.app, `/api/tickets/${ticket.id}/confirm`, ctx.token);

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("spec is incomplete");
  });

  it("refuses a start that skipped the queue", async () => {
    const ticket = ctx.db.createTicket({
      title: "Add email digests",
      goal: "One digest per thread per day",
      out_of_scope: "Per-user frequency",
      acceptance: "3 comments produce 1 digest with 3 rows",
      likely_files: ["src/digest/"],
    });
    ctx.db.confirmTicket(ticket.id);

    const response = await post(ctx.app, `/api/tickets/${ticket.id}/transition`, ctx.token, {
      to: "in_progress",
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("only a queued ticket can start");
  });
});

describe("live board", () => {
  it("pushes a content-free tick and the snapshot carries the new ticket", async () => {
    const { db, app, token } = setup();

    const response = await app.request(`http://${HOST}/api/ticks?t=${encodeURIComponent(token)}`, {
      headers: { host: HOST, origin: ORIGIN },
    });
    expect(response.status).toBe(200);

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";

    // Wait for the hello frame so the subscription is definitely live.
    while (!buffered.includes("event: hello")) {
      // Reading a stream in order is the whole test; parallel reads would race.
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await reader.read();
      if (done) throw new Error("stream closed before hello");
      buffered += decoder.decode(value, { stream: true });
    }

    db.createTicket({ title: "Add email digests" });

    const deadline = Date.now() + 5000;
    while (!buffered.includes("event: tick") && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
    }
    await reader.cancel();

    expect(buffered).toContain("event: tick");
    // The tick is content-free. The title only exists in the snapshot.
    expect(buffered).not.toContain("Add email digests");
    expect(buffered).toMatch(/"rev":\d+/);

    const snapshot = await app.request(`http://${HOST}/api/snapshot`, {
      headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
    });
    const body = (await snapshot.json()) as { tickets: Array<{ title: string }> };
    expect(body.tickets.map((ticket) => ticket.title)).toContain("Add email digests");
  });
});

describe("turn status", () => {
  /**
   * The panel's status line is only as honest as the snapshot it reads: it must
   * carry the label the tool event produced and then clear itself, or a finished
   * turn leaves "Reading app.ts" on screen forever.
   */
  it("carries a tool label in the snapshot and clears it when the turn ends", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    let release: (() => void) | undefined;

    const app = createApp({
      db,
      token,
      port: PORT,
      // The status line is the subject; the index is noise here.
      index: async () => {
        throw new Error("git is missing");
      },
      plan: async (_messages, _brief, _draft, _board, onStatus) => {
        onStatus?.({
          label: "Reading src/server/app.ts",
          tool: "read",
          actions: [
            {
              id: "action-1",
              tool: "read",
              name: "Read",
              detail: "src/server/app.ts",
              label: "Reading src/server/app.ts",
              state: "running",
              startedAt: Date.now(),
            },
          ],
        });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        onStatus?.({ label: "Thinking", tool: null, actions: [] });
        return { reply: "ok", questions: [], cards: [] };
      },
    });

    const snapshot = async () => {
      const response = await app.request(`http://${HOST}/api/snapshot`, {
        headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
      });
      return (await response.json()) as {
        turnStatus: {
          label?: string;
          tool?: string | null;
          startedAt?: number;
          actions?: Array<Record<string, unknown>>;
        } | null;
      };
    };

    const turn = post(app, "/api/orchestrator/messages", token, { text: "read the app" });

    const running = await vi.waitFor(
      async () => {
        const body = await snapshot();
        if (body.turnStatus?.label !== "Reading src/server/app.ts") {
          throw new Error("the tool label has not arrived yet");
        }
        return body.turnStatus;
      },
      { timeout: 15_000, interval: 10 },
    );

    // The planner's trace is on the same status, so the wizard and the panel
    // fold the same rows instead of growing a second vocabulary.
    expect(running.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Read", detail: "src/server/app.ts" }),
      ]),
    );
    // The turn's clock rides the status: a page that joins late still counts
    // the turn instead of restarting at zero.
    expect(running.startedAt).toEqual(expect.any(Number));

    release?.();
    expect((await turn).status).toBe(200);

    await vi.waitFor(
      async () => {
        const body = await snapshot();
        if (body.turnStatus !== null) throw new Error("the turn status has not cleared yet");
      },
      { timeout: 15_000, interval: 10 },
    );
  });
});

describe("starting a ticket", () => {
  /**
   * The worktree is the ticket's claim to a place to work. Starting before it
   * exists would put a card in `in_progress` with nowhere to run, so the order
   * matters as much as the outcome.
   */
  it("gives the ticket its worktree before the state moves", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ticket: { state: string; branch: string };
      worktree: { path: string; branch: string; created: boolean };
    };
    expect(body.ticket.state).toBe("in_progress");
    expect(body.worktree).toEqual({
      path: join(repoRoot, ".zelio", "worktrees", ticket.id),
      branch: "feat/add-email-digests",
      created: true,
    });
    expect(body.ticket.branch).toBe("feat/add-email-digests");
    expect(db.getTicket(ticket.id)?.branch).toBe("feat/add-email-digests");
    expect(existsSync(join(body.worktree.path, "README.md"))).toBe(true);
  });

  it("keeps the ticket queued, with no worktree, when it cannot get one", async () => {
    const repoRoot = tempDir("zelio-not-a-repo-");
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; kind: string };
    expect(body.kind).toBe("not-a-repo");
    expect(body.error).toContain("not a git repository");
    expect(db.getTicket(ticket.id)?.state).toBe("queued");
    expect(existsSync(join(repoRoot, ".zelio"))).toBe(false);
  });

  it("does not create a worktree for a start it refuses", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    // Confirmed, but never queued: a start is not allowed from `todo`.
    const ticket = db.createTicket({
      title: "Add email digests",
      goal: "One digest per thread per day",
      out_of_scope: "Per-user frequency",
      acceptance: "3 comments produce 1 digest with 3 rows",
      likely_files: ["src/digest/"],
    });
    db.confirmTicket(ticket.id);

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("only a queued ticket can start");
    expect(existsSync(join(repoRoot, ".zelio", "worktrees"))).toBe(false);
  });

  it("reuses the worktree of a ticket sent back from review", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);
    const start = `/api/tickets/${ticket.id}/transition`;

    const first = await post(app, start, token, { to: "in_progress" });
    const firstBody = (await first.json()) as { worktree: { path: string; branch: string } };
    await waitForRun(db, ticket.id);
    await post(app, start, token, { to: "review" });
    const again = await post(app, start, token, { to: "in_progress" });

    expect(again.status).toBe(200);
    const body = (await again.json()) as {
      ticket: { state: string; branch: string };
      worktree: { path: string; branch: string; created: boolean };
    };
    expect(body.ticket.state).toBe("in_progress");
    expect(body.worktree.path).toBe(firstBody.worktree.path);
    expect(body.worktree.branch).toBe(firstBody.worktree.branch);
    expect(body.ticket.branch).toBe(firstBody.worktree.branch);
    expect(body.worktree.created).toBe(false);
  });

  it("starts two tickets with the same title on two branches", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot, 1);
    const first = queued(db, "Add title search to the board");
    const start = (id: string) =>
      post(app, `/api/tickets/${id}/transition`, token, { to: "in_progress" });

    const one = await start(first.id);
    await vi.waitFor(
      () => {
        expect(
          db
            .listComments(first.id)
            .some((comment) => comment.text.startsWith("Execution needs attention:")),
        ).toBe(true);
      },
      { timeout: 15_000, interval: 10 },
    );
    // Queue only after the first lifecycle ends: otherwise the allocator can
    // automatically start the second ticket before this test's explicit POST.
    const second = queued(db, "Add title search to the board");
    const two = await start(second.id);

    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    const oneBody = (await one.json()) as { worktree: { path: string; branch: string } };
    const twoBody = (await two.json()) as { worktree: { path: string; branch: string } };
    expect(oneBody.worktree.branch).toBe("feat/add-title-search-to-the-board");
    expect(twoBody.worktree.branch).toBe(`feat/add-title-search-to-the-board-${second.id}`);
    expect(gitBranch(oneBody.worktree.path)).toBe(oneBody.worktree.branch);
    expect(gitBranch(twoBody.worktree.path)).toBe(twoBody.worktree.branch);
    expect(
      execFileSync("git", ["-C", repoRoot, "branch", "--list", "zelio/*"], { encoding: "utf8" }),
    ).toBe("");
    await vi.waitFor(
      () =>
        expect(
          db
            .listComments(second.id)
            .some((comment) => comment.text.startsWith("Execution needs attention:")),
        ).toBe(true),
      { timeout: 15_000, interval: 10 },
    );
  });

  it("records the branch an older id-derived checkout is actually on", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);
    mkdirSync(join(repoRoot, ".zelio", "worktrees"), { recursive: true });
    execFileSync(
      "git",
      ["-C", repoRoot, "worktree", "add", "-b", `zelio/${ticket.id}`, path, "main"],
      { env: GIT_ENV, encoding: "utf8" },
    );

    const response = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });

    expect(response.status).toBe(200);
    expect(db.getTicket(ticket.id)?.branch).toBe(`zelio/${ticket.id}`);
    expect(
      execFileSync("git", ["-C", path, "branch", "--show-current"], { encoding: "utf8" }).trim(),
    ).toBe(`zelio/${ticket.id}`);
  });
});

describe("closing a ticket", () => {
  it("retires the checkout and branch locally and on origin when a review card is moved to done", async () => {
    const { root } = repoWithOrigin();
    const { db, app, token } = setup(root);
    const ticket = queued(db);
    const start = `/api/tickets/${ticket.id}/transition`;

    expect((await post(app, start, token, { to: "in_progress" })).status).toBe(200);
    await waitForRun(db, ticket.id);
    const path = join(root, ".zelio", "worktrees", ticket.id);
    const branch = db.getTicket(ticket.id)?.branch ?? "";
    // The unmerged pull request exists: the branch is on origin before the close.
    gitIn(path, "push", "-q", "-u", "origin", "HEAD");
    expect(gitIn(root, "ls-remote", "--heads", "origin", branch)).toContain(branch);

    expect((await post(app, start, token, { to: "review" })).status).toBe(200);
    const done = await post(app, start, token, { to: "done" });

    expect(done.status).toBe(200);
    expect(db.getTicket(ticket.id)?.state).toBe("done");
    expect(existsSync(path)).toBe(false);
    expect(gitIn(root, "worktree", "list", "--porcelain")).not.toContain(path);
    expect(gitIn(root, "branch", "--list", branch)).toBe("");
    await vi.waitFor(() => expect(gitIn(root, "ls-remote", "--heads", "origin", branch)).toBe(""), {
      timeout: 5_000,
    });
  }, 60_000);

  it("still closes locally when origin is unreachable", async () => {
    const root = gitRepo();
    gitIn(root, "remote", "add", "origin", join(tempDir("zelio-missing-origin-"), "nope.git"));
    const { db, app, token } = setup(root);
    const ticket = queued(db);
    const start = `/api/tickets/${ticket.id}/transition`;

    expect((await post(app, start, token, { to: "in_progress" })).status).toBe(200);
    await waitForRun(db, ticket.id);
    const path = join(root, ".zelio", "worktrees", ticket.id);
    const branch = db.getTicket(ticket.id)?.branch ?? "";

    expect((await post(app, start, token, { to: "review" })).status).toBe(200);
    const done = await post(app, start, token, { to: "done" });

    // No error for the person to clear: the card is Done, the local claim is gone.
    expect(done.status).toBe(200);
    expect(db.getTicket(ticket.id)?.state).toBe("done");
    expect(existsSync(path)).toBe(false);
    expect(gitIn(root, "branch", "--list", branch)).toBe("");
  }, 60_000);

  it("stops a live reviewer before retiring its worktree", async () => {
    const repoRoot = gitRepo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const gated = gatedRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime: gated.runtime });
    const ticket = queued(db);
    db.transition(ticket.id, "in_progress");
    db.transition(ticket.id, "review");

    const review = await post(app, `/api/tickets/${ticket.id}/comments`, token, {
      text: "@reviewer please check the retry path",
    });
    expect(review.status).toBe(201);
    await vi.waitFor(
      () => {
        if (!gated.ready()) throw new Error("the reviewer run never started");
      },
      { timeout: 15_000, interval: 10 },
    );

    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);
    const branch = db.getTicket(ticket.id)?.branch ?? "";
    expect(existsSync(path)).toBe(true);

    const done = await post(app, `/api/tickets/${ticket.id}/transition`, token, { to: "done" });

    expect(done.status).toBe(200);
    expect(gated.aborted()).toBe(true);
    expect(db.getTicket(ticket.id)?.state).toBe("done");
    expect(existsSync(path)).toBe(false);
    expect(gitIn(repoRoot, "branch", "--list", branch)).toBe("");
  }, 60_000);

  it("keeps the checkout and branch for in progress, blocked, review and cancelled", async () => {
    const root = gitRepo();
    const { db, app, token } = setup(root);
    const ticket = queued(db);
    const start = `/api/tickets/${ticket.id}/transition`;
    const path = join(root, ".zelio", "worktrees", ticket.id);

    expect((await post(app, start, token, { to: "in_progress" })).status).toBe(200);
    await waitForRun(db, ticket.id);
    const branch = db.getTicket(ticket.id)?.branch ?? "";

    const kept = () => {
      expect(existsSync(join(path, ".git"))).toBe(true);
      expect(gitIn(root, "branch", "--list", branch)).toContain(branch);
    };

    kept();
    expect((await post(app, start, token, { to: "blocked" })).status).toBe(200);
    kept();
    expect((await post(app, start, token, { to: "in_progress" })).status).toBe(200);
    await waitForRun(db, ticket.id);
    kept();
    expect((await post(app, start, token, { to: "review" })).status).toBe(200);
    kept();
    expect((await post(app, start, token, { to: "in_progress" })).status).toBe(200);
    await waitForRun(db, ticket.id);
    kept();
    expect((await post(app, start, token, { to: "cancelled" })).status).toBe(200);
    kept();
  }, 60_000);
});

describe("deleting a ticket", () => {
  it("removes the card with its comments and answers 404 for it afterwards", async () => {
    const { db, app, token } = setup();
    const ticket = queued(db);
    db.addComment({ ticket_id: ticket.id, type: "comment", author: "user", text: "thanks" });
    expect(db.listComments(ticket.id)).toHaveLength(1);

    const removed = await remove(app, `/api/tickets/${ticket.id}`, token);

    expect(removed.status).toBe(200);
    const detail = await call(app, `/api/tickets/${ticket.id}`, token);
    expect(detail.status).toBe(404);
    expect(db.listComments(ticket.id)).toEqual([]);

    const board = await call(app, "/api/tickets", token);
    const body = (await board.json()) as { tickets: { id: string }[] };
    expect(body.tickets.some((row) => row.id === ticket.id)).toBe(false);
  });

  it("answers 404 for an id the board never had", async () => {
    const { db, app, token } = setup();

    const removed = await remove(app, "/api/tickets/T-does-not-exist", token);

    expect(removed.status).toBe(404);
    expect(db.listTickets()).toEqual([]);
  });

  it("removes the card, its worktree and its ticket branch", async () => {
    const repoRoot = gitRepo();
    const { db, app, token } = setup(repoRoot);
    const ticket = queued(db);
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);
    await waitForRun(db, ticket.id);
    const branch = db.getTicket(ticket.id)?.branch ?? "";

    const removed = await remove(app, `/api/tickets/${ticket.id}`, token);

    expect(removed.status).toBe(200);
    expect(db.getTicket(ticket.id)).toBeNull();
    expect(existsSync(join(repoRoot, ".zelio", "worktrees", ticket.id))).toBe(false);
    expect(gitIn(repoRoot, "worktree", "list", "--porcelain")).not.toContain(
      `.zelio/worktrees/${ticket.id}`,
    );
    expect(gitIn(repoRoot, "branch", "--list", branch)).toBe("");
  });

  it("gives a deleted ticket's old run token nothing to claim", async () => {
    const repoRoot = gitRepo();
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const gated = gatedRuntime();
    const app = createApp({ db, token, port: PORT, repoRoot, runtime: gated.runtime });

    const ticket = queued(db);
    const started = await post(app, `/api/tickets/${ticket.id}/transition`, token, {
      to: "in_progress",
    });
    expect(started.status).toBe(200);
    await vi.waitFor(
      () => {
        if (!gated.env().ZELIO_TICKET_TOKEN || !gated.ready()) {
          throw new Error("the run never got its token");
        }
      },
      { timeout: 15_000, interval: 10 },
    );
    const runToken = gated.env().ZELIO_TICKET_TOKEN ?? "";
    const path = join(repoRoot, ".zelio", "worktrees", ticket.id);

    expect((await remove(app, `/api/tickets/${ticket.id}`, token)).status).toBe(200);

    expect(gated.aborted()).toBe(true);
    expect(existsSync(path)).toBe(false);

    const claimed = await post(
      app,
      `/api/tickets/${ticket.id}/status`,
      undefined,
      { to: "review" },
      { "x-zelio-ticket-token": runToken },
    );
    expect(claimed.status).toBeGreaterThanOrEqual(400);
    expect(claimed.status).toBeLessThan(500);
    expect(db.getTicket(ticket.id)).toBeNull();
  });
});

describe("pairing route", () => {
  it("returns a QR and a one-time link from the live tunnel", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      runtime: idleRuntime(),
      phone: {
        pair: () => ({
          url: "https://api.test/#/pair?board=f9f4f4cd-9430-44fd-aa8a-e24a1949946d&code=code-1",
          expiresAt: new Date(0).toISOString(),
        }),
      },
    });

    const response = await post(app, "/api/cloud/pair", token, {});
    expect(response.status).toBe(200);
    const body = (await response.json()) as { url: string; qr: string; expiresAt: string };
    expect(body.url).toContain("/#/pair?board=");
    expect(body.qr).toMatch(/^data:image\/png;base64,/);
    expect(body.expiresAt).toBe(new Date(0).toISOString());
  });

  it("says the tunnel is offline instead of minting a code nobody can redeem", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      runtime: idleRuntime(),
      account: async () => SIGNED_IN,
      phone: { pair: () => null },
    });

    const response = await post(app, "/api/cloud/pair", token, {});
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "tunnel_offline" });
  });

  it("asks a signed-out board to sign in, since the board itself needs no account", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      runtime: idleRuntime(),
      account: async () => null,
      phone: { pair: () => null },
    });

    const response = await post(app, "/api/cloud/pair", token, {});
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "signed_out" });
  });

  it("starts the sign-in from the board and passes its answer through", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const signIn = vi.fn(async () => ({ status: "started" as const }));
    const app = createApp({
      db,
      token,
      port: PORT,
      runtime: idleRuntime(),
      account: async () => null,
      phone: { pair: () => null, signIn },
    });

    const response = await post(app, "/api/cloud/login", token, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "started" });
    expect(signIn).toHaveBeenCalledTimes(1);

    // Without the shell token it is refused like every other write.
    expect((await post(app, "/api/cloud/login", undefined, {})).status).toBe(401);
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it("skips the phone alert quietly when nobody is signed in", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const plannerQuestion = vi.fn(async () => undefined);
    const conversation = db.newTaskConversation();
    db.setPlan(
      {
        reply: "Choose",
        cards: [],
        questions: [
          {
            id: "q1",
            text: "Which?",
            derived: false,
            options: [{ id: "a", label: "A", cost: "", recommended: false }],
          },
        ],
      },
      conversation.id,
    );
    const app = createApp({
      db,
      token,
      port: PORT,
      runtime: idleRuntime(),
      account: async () => null,
      phone: { pair: () => null, plannerQuestion },
    });

    const response = await post(app, "/api/orchestrator/planner-question", token, {
      conversationId: conversation.id,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "skipped", reason: "signed_out" });
    expect(plannerQuestion).not.toHaveBeenCalled();
  });
});

const SIGNED_IN = {
  id: "user-1",
  name: "Test Person",
  email: "person@example.test",
  avatarUrl: null,
};
