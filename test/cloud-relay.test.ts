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
  id?: string;
  method?: string;
  path?: string;
  status?: number;
  body?: string;
  secret?: string;
  build?: string;
  code?: string;
  expiresAt?: number;
  n?: number;
  rev?: number;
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

    socket.on("message", (data) => {
      const frame = JSON.parse(data.toString()) as Frame;
      received.push(frame);

      if (frame.t === "hello") {
        socket.send(
          JSON.stringify({
            t: "req",
            id: "req-1",
            method: "GET",
            path: "/api/tickets",
            headers: { accept: "application/json", "x-zelio-token": "stolen" },
          }),
        );
      }
    });
  });

  cleanups.push(async () => {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return { url: `http://127.0.0.1:${port}`, auth, received };
}

describe("Mac phone tunnel", () => {
  it("dials out, runs the request in-process, and strips x-zelio-* headers", async () => {
    const repo = tempRepo();
    const fake = await fakeRelay();
    const credentialsFile = join(repo, "credentials.json");
    saveCredentials(credentials(fake.url), credentialsFile);

    const seen: Array<string | undefined> = [];
    const relay = createBoardRelay({
      zelioDir: join(repo, ".zelio"),
      port: 7400,
      build: "build-1",
      rev: () => 3,
      app: {
        fetch(request) {
          seen.push(request.headers.get("x-zelio-token") ?? undefined);
          return Response.json({ tickets: [] });
        },
      },
      apiUrl: fake.url,
      credentialsFile,
      env: {},
      heartbeatMs: 60_000,
      log: { log: vi.fn(), warn: vi.fn() },
    });
    cleanups.push(() => relay.stop());

    relay.start();

    await vi.waitFor(() => expect(fake.received.some((frame) => frame.t === "res")).toBe(true), {
      timeout: 15_000,
      interval: 10,
    });

    expect(fake.auth[0]).toBe("Bearer access-1");
    const hello = fake.received.find((frame) => frame.t === "hello");
    expect(hello).toMatchObject({
      boardId: BOARD_ID,
      build: "build-1",
      protocol: 1,
    });
    expect(hello?.secret?.length).toBeGreaterThanOrEqual(32);
    expect(hello?.rev).toBe(3);
    expect(seen).toEqual([undefined]);

    relay.notifyChange(9);
    const tick = await vi.waitFor(
      () => {
        const found = fake.received.find((frame) => frame.t === "rev");
        if (!found) throw new Error("no rev tick yet");
        return found;
      },
      { timeout: 15_000, interval: 10 },
    );
    expect(tick.n).toBe(9);

    const answer = fake.received.find((frame) => frame.t === "res");
    expect(answer).toMatchObject({ id: "req-1", status: 200 });
    expect(JSON.parse(String(answer?.body))).toEqual({ tickets: [] });
  });

  it("issues one-time code frames only while connected", async () => {
    const repo = tempRepo();
    const fake = await fakeRelay();
    const credentialsFile = join(repo, "credentials.json");
    saveCredentials(credentials(fake.url), credentialsFile);

    const relay = createBoardRelay({
      zelioDir: join(repo, ".zelio"),
      port: 7400,
      build: "build-1",
      app: { fetch: () => Response.json({}) },
      apiUrl: fake.url,
      credentialsFile,
      env: {},
      heartbeatMs: 60_000,
      log: { log: vi.fn(), warn: vi.fn() },
    });
    cleanups.push(() => relay.stop());

    expect(relay.pair()).toBeNull();

    relay.start();
    await vi.waitFor(() => expect(fake.received.some((frame) => frame.t === "hello")).toBe(true), {
      timeout: 15_000,
      interval: 10,
    });

    const link = relay.pair();
    expect(link?.url).toMatch(/\/#\/pair\?board=.*&code=/);
    const pair = await vi.waitFor(
      () => {
        const found = fake.received.find((frame) => frame.t === "pair");
        if (!found) throw new Error("no pair frame yet");
        return found;
      },
      { timeout: 15_000, interval: 10 },
    );
    expect(pair.code?.length).toBeGreaterThanOrEqual(32);
    expect(pair.expiresAt).toBeGreaterThan(Date.now());
  });
});
