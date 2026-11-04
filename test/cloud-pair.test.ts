import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeBoardState } from "../src/cloud/board.js";
import { saveCredentials, type Credentials } from "../src/cloud/credentials.js";
import { pairCommand } from "../src/cloud/pair.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const BOARD_ID = "f9f4f4cd-9430-44fd-aa8a-e24a1949946d";

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-pair-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  writeBoardState(join(dir, ".zelio", "board.json"), {
    boardId: BOARD_ID,
    remoteKey: null,
    registeredAt: new Date(0).toISOString(),
  });
  return dir;
}

function credentials(apiUrl: string, overrides: Partial<Credentials> = {}): Credentials {
  return {
    issuer: apiUrl,
    clientId: "zelio-cli",
    resource: "https://api.zelio.dev",
    accessToken: "access-1",
    refreshToken: "refresh-1",
    expiresAt: Date.now() + 3_600_000,
    obtainedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

interface Recorded {
  path: string;
  authorization: string | null;
}

interface FakePairApi {
  url: string;
  calls: Recorded[];
  /** Refuse the first N mobile-token calls with 401. */
  refuseMobile(count: number): void;
  setMobileStatus(status: number): void;
}

async function fakePairApi(): Promise<FakePairApi> {
  const calls: Recorded[] = [];
  let refusals = 0;
  let mobileStatus = 200;

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();

    const path = request.url ?? "/";
    calls.push({ path, authorization: request.headers.authorization ?? null });

    const json = (status: number, payload: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };

    if (request.method === "POST" && path === "/oauth2/token") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "refresh_token") return json(400, { error: "invalid_grant" });
      return json(200, {
        access_token: "access-2",
        refresh_token: "refresh-2",
        expires_in: 3_600,
        token_type: "Bearer",
      });
    }

    if (request.method === "POST" && path.endsWith("/mobile-token")) {
      if (refusals > 0) {
        refusals -= 1;
        return json(401, { error: "expired", code: "expired" });
      }
      if (mobileStatus !== 200) return json(mobileStatus, { error: "nope", code: "nope" });
      if (
        request.headers.authorization !== "Bearer access-1" &&
        request.headers.authorization !== "Bearer access-2"
      ) {
        return json(401, { error: "bad token", code: "invalid" });
      }
      return json(200, {
        token: "phone-token",
        boardId: BOARD_ID,
        expiresAt: new Date(0).toISOString(),
      });
    }

    return json(404, { error: "not found", code: "not_found" });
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
    url: `http://127.0.0.1:${port}`,
    calls,
    refuseMobile(count) {
      refusals = count;
    },
    setMobileStatus(status) {
      mobileStatus = status;
    },
  };
}

function makeLog() {
  return { log: vi.fn(), error: vi.fn() };
}

describe("zelio pair", () => {
  it("prints a QR link that carries the mobile token in the fragment", async () => {
    const repo = tempRepo();
    const api = await fakePairApi();
    const credentialsFile = join(repo, "credentials.json");
    saveCredentials(credentials(api.url), credentialsFile);

    const qr = vi.fn();
    const log = makeLog();
    const code = await pairCommand(["--root", repo, "--api-url", api.url], {
      credentialsFile,
      env: {},
      qr,
      log,
    });

    expect(code).toBe(0);
    expect(qr).toHaveBeenCalledTimes(1);
    const url = String(qr.mock.calls[0]?.[0]);
    expect(url).toContain(`/b/${BOARD_ID}#`);
    expect(url).toContain("phone-token");
    expect(api.calls[0]?.authorization).toBe("Bearer access-1");
    expect(log.error).not.toHaveBeenCalled();
  });

  it("refreshes a rejected access token and retries once", async () => {
    const repo = tempRepo();
    const api = await fakePairApi();
    const credentialsFile = join(repo, "credentials.json");
    saveCredentials(credentials(api.url, { expiresAt: Date.now() + 3_600_000 }), credentialsFile);
    api.refuseMobile(1);

    const code = await pairCommand(["--root", repo, "--api-url", api.url], {
      credentialsFile,
      env: {},
      qr: vi.fn(),
      log: makeLog(),
    });

    expect(code).toBe(0);
    expect(api.calls.some((call) => call.path === "/oauth2/token")).toBe(true);
    expect(api.calls.at(-1)?.authorization).toBe("Bearer access-2");
  });

  it("explains that the board has to run once before pairing", async () => {
    const repo = mkdtempSync(join(tmpdir(), "zelio-pair-empty-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    const log = makeLog();

    const code = await pairCommand(["--root", repo], { env: {}, log });
    expect(code).toBe(1);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining("no board id"));
  });

  it("explains that the user has to log in", async () => {
    const repo = tempRepo();
    const log = makeLog();

    const code = await pairCommand(["--root", repo], {
      credentialsFile: join(repo, "missing.json"),
      env: {},
      log,
    });
    expect(code).toBe(1);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining("Not signed in"));
  });

  it("reports a board the cloud no longer knows", async () => {
    const repo = tempRepo();
    const api = await fakePairApi();
    api.setMobileStatus(404);
    const credentialsFile = join(repo, "credentials.json");
    saveCredentials(credentials(api.url), credentialsFile);
    const log = makeLog();

    const code = await pairCommand(["--root", repo, "--api-url", api.url], {
      credentialsFile,
      env: {},
      qr: vi.fn(),
      log,
    });
    expect(code).toBe(1);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining("no longer knows"));
  });

  it("uses the API the login was made against when nothing is passed", async () => {
    const repo = tempRepo();
    const api = await fakePairApi();
    const credentialsFile = join(repo, "credentials.json");
    saveCredentials(credentials(api.url, { apiUrl: api.url }), credentialsFile);

    const qr = vi.fn();
    const log = makeLog();

    const code = await pairCommand(["--root", repo], { credentialsFile, env: {}, qr, log });

    expect(code).toBe(0);
    expect(qr).toHaveBeenCalledTimes(1);
    expect(api.calls[0]?.path).toBe(`/v1/boards/${BOARD_ID}/mobile-token`);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("says the API rejected the session rather than only the status", async () => {
    const repo = tempRepo();
    const api = await fakePairApi();
    api.refuseMobile(2);
    const credentialsFile = join(repo, "credentials.json");
    saveCredentials(credentials(api.url, { apiUrl: api.url }), credentialsFile);
    const log = makeLog();

    const code = await pairCommand(["--root", repo], {
      credentialsFile,
      env: {},
      qr: vi.fn(),
      log,
    });

    expect(code).toBe(1);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining("rejected this session (401)"));
  });
});
