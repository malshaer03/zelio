import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  boardPlace,
  createBoardPresence,
  readBoardState,
  writeBoardState,
  type BoardPresence,
} from "../src/cloud/board.js";
import { loadCredentials, saveCredentials, type Credentials } from "../src/cloud/credentials.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the board to check in");
    // A poll is the point: the presence loop owns its own clock.
    // oxlint-disable-next-line no-await-in-loop
    await sleep(10);
  }
}

function tempRepo(remote: string | null): string {
  const root = mkdtempSync(join(tmpdir(), "zelio-board-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: root });
  if (remote) execFileSync("git", ["-C", root, "remote", "add", "origin", remote]);
  return root;
}

function credentials(overrides: Partial<Credentials> = {}): Credentials {
  return {
    issuer: "https://issuer.test/neondb/auth",
    clientId: "zelio-cli",
    resource: "https://api.zelio.dev",
    accessToken: "access-1",
    refreshToken: "refresh-1",
    expiresAt: Date.now() + 3_600_000,
    obtainedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

function saveCreds(repo: string, overrides: Partial<Credentials> = {}): string {
  const file = join(repo, "credentials.json");
  saveCredentials(credentials(overrides), file);
  return file;
}

interface RecordedCall {
  method: string;
  path: string;
  authorization: string | null;
  body: Record<string, unknown> | null;
}

interface FakeBoard {
  id: string;
  name: string;
  remoteKey: string | null;
  lastSeenAt: string;
}

interface FakeApi {
  apiUrl: string;
  calls: RecordedCall[];
  boards: Map<string, FakeBoard>;
  failNext(count: number): void;
  unauthorizedNext(count: number): void;
  remove(boardId: string): void;
}

/** Every answer from the fake registry is JSON. */
function json(response: import("node:http").ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

/** The two registry routes this feature is allowed to call, and nothing else. */
async function startApi(): Promise<FakeApi> {
  const calls: RecordedCall[] = [];
  const boards = new Map<string, FakeBoard>();
  let nextId = 1;
  let failures = 0;
  let unauthorized = 0;

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);

    const text = Buffer.concat(chunks).toString();
    let body: Record<string, unknown> | null = null;
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      body = null;
    }

    const path = request.url ?? "/";
    calls.push({
      method: request.method ?? "GET",
      path,
      authorization: request.headers.authorization ?? null,
      body,
    });

    if (unauthorized > 0) {
      unauthorized -= 1;
      return json(response, 401, { error: "expired", code: "expired" });
    }
    if (failures > 0) {
      failures -= 1;
      return json(response, 500, { error: "internal", code: "internal" });
    }
    if (!/^Bearer access-\d+$/.test(request.headers.authorization ?? "")) {
      return json(response, 401, { error: "bad token", code: "invalid" });
    }

    if (request.method === "POST" && path === "/v1/boards") {
      const name = String(body?.name ?? "");
      const remoteKey = typeof body?.remoteKey === "string" ? body.remoteKey : null;
      const existing = remoteKey
        ? [...boards.values()].find((board) => board.remoteKey === remoteKey)
        : undefined;

      if (existing) {
        existing.name = name;
        existing.lastSeenAt = new Date().toISOString();
        return json(response, 201, { board: existing });
      }

      const board: FakeBoard = {
        id: `board-${nextId++}`,
        name,
        remoteKey,
        lastSeenAt: new Date().toISOString(),
      };
      boards.set(board.id, board);
      return json(response, 201, { board });
    }

    const heartbeat = /^\/v1\/boards\/([^/]+)\/heartbeat$/.exec(path);
    if (request.method === "POST" && heartbeat) {
      const board = boards.get(heartbeat[1] ?? "");
      if (!board) return json(response, 404, { error: "board not found", code: "not_found" });
      board.lastSeenAt = new Date().toISOString();
      return json(response, 200, { board });
    }

    const one = /^\/v1\/boards\/([^/]+)$/.exec(path);
    if (request.method === "GET" && one) {
      const board = boards.get(one[1] ?? "");
      if (!board) return json(response, 404, { error: "board not found", code: "not_found" });
      return json(response, 200, { board });
    }

    return json(response, 404, { error: "not found", code: "not_found" });
  });

  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });

  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );

  return {
    apiUrl: `http://127.0.0.1:${port}`,
    calls,
    boards,
    failNext(count) {
      failures = count;
    },
    unauthorizedNext(count) {
      unauthorized = count;
    },
    remove(boardId) {
      boards.delete(boardId);
    },
  };
}

function presenceFor(
  repo: string,
  api: FakeApi,
  credentialsFile: string,
  log: Pick<Console, "log" | "warn">,
  intervalMs = 60_000,
): BoardPresence {
  return createBoardPresence({
    root: repo,
    zelioDir: join(repo, ".zelio"),
    apiUrl: api.apiUrl,
    credentialsFile,
    intervalMs,
    env: {},
    log,
  });
}

describe("board place", () => {
  it("names the machine without its mDNS suffix and the folder by its last segment", () => {
    expect(boardPlace("/Users/someone/code/zelio-review", "Studio.local")).toEqual({
      machine: "Studio",
      folder: "zelio-review",
    });
  });

  it("reports nothing rather than an empty name", () => {
    expect(boardPlace("/", "")).toEqual({ machine: null, folder: null });
  });
});

describe("board presence", () => {
  it("registers the repo, persists the id, and checks in", async () => {
    const remote = "https://github.com/example/zelio.git";
    const repo = tempRepo(remote);
    const api = await startApi();
    const log = { log: vi.fn(), warn: vi.fn() };
    const presence = presenceFor(repo, api, saveCreds(repo), log);

    await presence.checkIn();

    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /v1/boards",
      "POST /v1/boards/board-1/heartbeat",
    ]);

    const body = api.calls[0]?.body ?? {};
    expect(Object.keys(body).toSorted()).toEqual(["folder", "machine", "name", "remoteKey"]);
    expect(body.name).toBe(basename(repo));
    expect(body.folder).toBe(basename(repo));
    // The folder's name only: the path above it carries the home directory.
    expect(JSON.stringify(body)).not.toContain(tmpdir());
    // The board is this folder, not the repo: no key the API could merge on.
    expect(body.remoteKey).toBeNull();

    // The one thing that must never cross the wire is the remote itself.
    expect(JSON.stringify(api.calls)).not.toContain(remote);
    expect(JSON.stringify(api.calls)).not.toContain("github.com");

    expect(readBoardState(join(repo, ".zelio", "board.json"))?.boardId).toBe("board-1");
    expect(api.boards.size).toBe(1);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("checks into the same board when the folder starts again", async () => {
    const remote = "git@github.com:example/zelio.git";
    const repo = tempRepo(remote);
    const api = await startApi();
    const credentialsFile = saveCreds(repo);
    const log = { log: vi.fn(), warn: vi.fn() };

    await presenceFor(repo, api, credentialsFile, log).checkIn();
    await presenceFor(repo, api, credentialsFile, log).checkIn();

    expect(api.boards.size).toBe(1);
    expect(
      api.calls.filter((call) => call.method === "POST" && call.path === "/v1/boards"),
    ).toHaveLength(1);
    expect(readBoardState(join(repo, ".zelio", "board.json"))?.boardId).toBe("board-1");
  });

  it("gives two clones of the same repo two boards", async () => {
    const remote = "https://github.com/example/zelio.git";
    const first = tempRepo(remote);
    const second = tempRepo(remote);
    const api = await startApi();
    const log = { log: vi.fn(), warn: vi.fn() };

    await presenceFor(first, api, saveCreds(first), log).checkIn();
    await presenceFor(second, api, saveCreds(second), log).checkIn();

    expect(api.boards.size).toBe(2);
    const ids = [first, second].map(
      (repo) => readBoardState(join(repo, ".zelio", "board.json"))?.boardId,
    );
    expect(new Set(ids).size).toBe(2);
  });

  it("does not reuse a board an older build registered by remote", async () => {
    const repo = tempRepo("https://github.com/example/zelio.git");
    const api = await startApi();
    const stateFile = join(repo, ".zelio", "board.json");
    writeBoardState(stateFile, {
      boardId: "shared-by-every-clone",
      remoteKey: "abc123",
      registeredAt: new Date(0).toISOString(),
    });

    await presenceFor(repo, api, saveCreds(repo), { log: vi.fn(), warn: vi.fn() }).checkIn();

    expect(api.calls.some((call) => call.path.includes("shared-by-every-clone"))).toBe(false);
    expect(readBoardState(stateFile)).toMatchObject({ boardId: "board-1", remoteKey: null });
  });

  it("checks in on the interval and stops on demand", async () => {
    const repo = tempRepo("https://github.com/example/zelio.git");
    const api = await startApi();
    const presence = presenceFor(
      repo,
      api,
      saveCreds(repo),
      {
        log: vi.fn(),
        warn: vi.fn(),
      },
      25,
    );

    const heartbeats = () => api.calls.filter((call) => call.path.endsWith("/heartbeat")).length;

    presence.start();
    await waitFor(() => heartbeats() >= 2);
    presence.stop();

    await sleep(60);
    const settled = heartbeats();
    await sleep(120);
    expect(heartbeats()).toBe(settled);
  });

  it("logs a failure once and retries in the background", async () => {
    const repo = tempRepo("https://github.com/example/zelio.git");
    const api = await startApi();
    const log = { log: vi.fn(), warn: vi.fn() };
    const presence = presenceFor(repo, api, saveCreds(repo), log);

    api.failNext(2);
    await presence.checkIn();
    await presence.checkIn();
    expect(log.warn).toHaveBeenCalledTimes(1);

    await presence.checkIn();
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining("is live in the cloud"));
  });

  it("stays quiet and local when nobody is signed in", async () => {
    const repo = tempRepo("https://github.com/example/zelio.git");
    const api = await startApi();
    const log = { log: vi.fn(), warn: vi.fn() };
    const presence = presenceFor(repo, api, join(repo, "missing.json"), log);

    await presence.checkIn();

    expect(api.calls).toHaveLength(0);
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.log).toHaveBeenCalledTimes(1);
  });

  it("reuses the saved board when the repo has no remote", async () => {
    const repo = tempRepo(null);
    const api = await startApi();
    const credentialsFile = saveCreds(repo);
    const log = { log: vi.fn(), warn: vi.fn() };

    await presenceFor(repo, api, credentialsFile, log).checkIn();
    const state = readBoardState(join(repo, ".zelio", "board.json"));
    expect(state?.remoteKey).toBeNull();

    const again = presenceFor(repo, api, credentialsFile, log);
    await again.checkIn();

    // A remote-less board can only be found by its saved id, so the second
    // start checks it and heartbeats it instead of creating a duplicate.
    expect(
      api.calls.filter((call) => call.method === "POST" && call.path === "/v1/boards"),
    ).toHaveLength(1);
    expect(
      api.calls.some((call) => call.method === "GET" && call.path === "/v1/boards/board-1"),
    ).toBe(true);

    api.remove("board-1");
    await again.checkIn();
    expect(readBoardState(join(repo, ".zelio", "board.json"))?.boardId).toBe("board-2");
  });

  it("refreshes an expired token before the first call", async () => {
    const repo = tempRepo("https://github.com/example/zelio.git");
    const api = await startApi();
    const issuer = await startIssuer("access-2");
    const credentialsFile = saveCreds(repo, { expiresAt: 0, issuer: issuer.url });
    const log = { log: vi.fn(), warn: vi.fn() };
    const presence = presenceFor(repo, api, credentialsFile, log);

    await presence.checkIn();

    expect(issuer.calls[0]?.get("grant_type")).toBe("refresh_token");
    expect(issuer.calls[0]?.get("refresh_token")).toBe("refresh-1");
    expect(api.calls[0]?.authorization).toBe("Bearer access-2");
    expect(loadCredentials(credentialsFile)?.refreshToken).toBe("refresh-2");
  });

  it("refreshes and retries once when the API says the token expired", async () => {
    const repo = tempRepo("https://github.com/example/zelio.git");
    const api = await startApi();
    const issuer = await startIssuer("access-2");
    const credentialsFile = saveCreds(repo, { issuer: issuer.url });
    const log = { log: vi.fn(), warn: vi.fn() };
    const presence = presenceFor(repo, api, credentialsFile, log);

    api.unauthorizedNext(1);
    await presence.checkIn();

    const registrations = api.calls.filter((call) => call.path === "/v1/boards");
    expect(registrations).toHaveLength(2);
    expect(registrations[1]?.authorization).toBe("Bearer access-2");
    expect(api.boards.size).toBe(1);
  });

  it("uses the API remembered by the login when no URL is passed", async () => {
    const repo = tempRepo("https://github.com/example/zelio.git");
    const api = await startApi();
    const credentialsFile = saveCreds(repo, { apiUrl: api.apiUrl });
    const log = { log: vi.fn(), warn: vi.fn() };

    const presence = createBoardPresence({
      root: repo,
      zelioDir: join(repo, ".zelio"),
      credentialsFile,
      intervalMs: 60_000,
      env: {},
      log,
    });

    await presence.checkIn();

    expect(api.calls[0]?.path).toBe("/v1/boards");
    expect(api.calls[0]?.authorization).toBe("Bearer access-1");
    expect(log.warn).not.toHaveBeenCalled();
  });
});

/** Stands in for the issuer's token endpoint; only refresh is exercised here. */
async function startIssuer(accessToken: string) {
  const calls: URLSearchParams[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || !request.url?.endsWith("/oauth2/token")) {
      response.writeHead(404).end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    calls.push(new URLSearchParams(Buffer.concat(chunks).toString()));

    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        access_token: accessToken,
        refresh_token: "refresh-2",
        expires_in: 3_600,
        token_type: "Bearer",
      }),
    );
  });

  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });

  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );

  return { url: `http://127.0.0.1:${port}`, calls };
}
