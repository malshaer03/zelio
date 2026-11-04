import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import { writeBoardState } from "../src/cloud/board.js";
import { saveCredentials, type Credentials } from "../src/cloud/credentials.js";
import { createBoardRelay } from "../src/cloud/relay.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const BOARD_ID = "f9f4f4cd-9430-44fd-aa8a-e24a1949946d";

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-relay-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  writeBoardState(join(dir, ".zelio", "board.json"), {
    boardId: BOARD_ID,
    remoteKey: null,
    registeredAt: new Date(0).toISOString(),
  });
  return dir;
}

function credentials(apiUrl: string): Credentials {
  return {
    issuer: apiUrl,
    clientId: "zelio-cli",
    resource: "https://api.zelio.dev",
    accessToken: "access-1",
    refreshToken: "refresh-1",
    expiresAt: Date.now() + 3_600_000,
    obtainedAt: new Date(0).toISOString(),
  };
}

interface Frame {
  t: string;
  id: string;
  status: number;
  body: string;
}

interface FakeRelay {
  url: string;
  auth: Array<string | undefined>;
  received: Frame[];
}

async function fakeRelay(): Promise<FakeRelay> {
  const auth: Array<string | undefined> = [];
  const received: Frame[] = [];
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });

  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const port = (server.address() as AddressInfo).port;

  server.on("connection", (socket: WebSocket, request) => {
    auth.push(request.headers.authorization);
    socket.send(JSON.stringify({ t: "req", id: "req-1", path: "/api/mobile/board" }));

    socket.on("message", (data) => {
      const frame = JSON.parse(data.toString()) as Frame;
      received.push(frame);
      if (received.length === 1) {
        socket.send(JSON.stringify({ t: "req", id: "req-2", path: "/api/profiles" }));
      }
    });
  });

  cleanups.push(async () => {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return {
    url: `http://127.0.0.1:${port}`,
    auth,
    received,
  };
}

describe("Mac relay", () => {
  it("connects out, forwards the mobile board, and refuses anything else", async () => {
    const repo = tempRepo();
    const fake = await fakeRelay();
    const credentialsFile = join(repo, "credentials.json");
    saveCredentials(credentials(fake.url), credentialsFile);

    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ tickets: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const relay = createBoardRelay({
      zelioDir: join(repo, ".zelio"),
      port: 7400,
      token: "local-token",
      apiUrl: fake.url,
      credentialsFile,
      env: {},
      fetchImpl,
      log: { log: vi.fn(), warn: vi.fn() },
    });
    cleanups.push(() => relay.stop());

    relay.start();

    await vi.waitFor(() => expect(fake.received).toHaveLength(2), { timeout: 3_000 });

    expect(fake.auth[0]).toBe("Bearer access-1");
    expect(fake.received[0]).toMatchObject({
      t: "res",
      id: "req-1",
      status: 200,
      body: JSON.stringify({ tickets: [] }),
    });
    expect(fake.received[1]).toMatchObject({ t: "res", id: "req-2", status: 404 });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:7400/api/mobile/board",
      expect.objectContaining({
        headers: expect.objectContaining({ "x-zelio-token": "local-token" }),
      }),
    );
  });
});
