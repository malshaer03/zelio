import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchPairLink, PairError, pairCommand } from "../src/cloud/pair.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

function tempRepo(token = "local-token"): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-pair-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".zelio"), { recursive: true });
  if (token) {
    writeFileSync(join(dir, ".zelio", "token"), `${token}\n`);
  }
  return dir;
}

interface FakeBoard {
  port: number;
  tokens: Array<string | undefined>;
  setStatus(status: number, body?: unknown): void;
}

async function fakeBoard(): Promise<FakeBoard> {
  const tokens: Array<string | undefined> = [];
  let status = 200;
  let body: unknown = {
    url: "https://api.zelio.test/#/pair?board=f9f4f4cd-9430-44fd-aa8a-e24a1949946d&code=abc",
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  };

  const server = createServer((request, response) => {
    tokens.push(request.headers["x-zelio-token"] as string | undefined);
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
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
    port,
    tokens,
    setStatus(next, payload = { error: "tunnel is not connected", code: "tunnel_offline" }) {
      status = next;
      body = payload;
    },
  };
}

function makeLog() {
  return { log: vi.fn(), error: vi.fn() };
}

describe("zelio pair", () => {
  it("asks the local board for a one-time code and prints the link", async () => {
    const repo = tempRepo();
    const board = await fakeBoard();
    const urls: string[] = [];

    const code = await pairCommand(["--root", repo, "--port", String(board.port)], {
      qr: (url) => urls.push(url),
      log: makeLog(),
    });

    expect(code).toBe(0);
    expect(board.tokens).toEqual(["local-token"]);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/#/pair?board=");
    expect(urls[0]).toContain("code=");
  });

  it("reports a missing local token instead of minting anything", async () => {
    const repo = tempRepo("");
    const board = await fakeBoard();

    await expect(fetchPairLink({ root: repo, port: board.port })).rejects.toMatchObject({
      status: 409,
    });
    expect(board.tokens).toEqual([]);
  });

  it("passes a tunnel-offline answer through as 409", async () => {
    const repo = tempRepo();
    const board = await fakeBoard();
    board.setStatus(409, {
      error: "The phone tunnel is not connected yet.",
      code: "tunnel_offline",
    });

    await expect(fetchPairLink({ root: repo, port: board.port })).rejects.toBeInstanceOf(PairError);
    await expect(fetchPairLink({ root: repo, port: board.port })).rejects.toMatchObject({
      status: 409,
      message: "The phone tunnel is not connected yet.",
    });
  });

  it("reports an unreachable board", async () => {
    const repo = tempRepo();
    await expect(fetchPairLink({ root: repo, port: 1 })).rejects.toMatchObject({
      status: 502,
    });
  });
});
