import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { choosePort, PORT_ATTEMPTS, portIsFree } from "../src/server/port.js";
import { snapshotCacheKey } from "../src/web/lib/snapshot-cache.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

function hold(port = 0): Promise<number> {
  const server = createServer();
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : port);
    });
  });
}

describe("choosing the board's port", () => {
  it("sees a port another board is holding", async () => {
    const taken = await hold();
    expect(await portIsFree(taken)).toBe(false);
  });

  it("moves a second board to the next free port", async () => {
    const taken = new Set([7400, 7401]);
    const isFree = async (port: number) => !taken.has(port);
    expect(await choosePort(7400, false, isFree)).toBe(7402);
  });

  it("keeps a port the person named, and refuses it when it is taken", async () => {
    const isFree = async (port: number) => port !== 7400;
    expect(await choosePort(7400, true, isFree)).toBeNull();
    expect(await choosePort(7500, true, isFree)).toBe(7500);
  });

  it("gives up after a bounded number of attempts", async () => {
    const tried: number[] = [];
    const isFree = async (port: number) => {
      tried.push(port);
      return false;
    };
    expect(await choosePort(7400, false, isFree)).toBeNull();
    expect(tried).toHaveLength(PORT_ATTEMPTS);
  });
});

describe("the snapshot cache key", () => {
  it("is different for two folders' tokens and stable for one", async () => {
    const first = await snapshotCacheKey({ token: "folder-a-token" });
    const second = await snapshotCacheKey({ token: "folder-b-token" });
    expect(first).toMatch(/^local:[0-9a-f]{64}$/);
    expect(second).not.toBe(first);
    expect(await snapshotCacheKey({ token: "folder-a-token" })).toBe(first);
  });

  it("never stores the token itself", async () => {
    expect(await snapshotCacheKey({ token: "secret-token" })).not.toContain("secret-token");
  });

  it("names a phone's slot by its board", async () => {
    expect(await snapshotCacheKey({ token: "", boardId: "b-1" })).toBe("board:b-1");
    expect(await snapshotCacheKey({ token: "", boardId: "b-2" })).toBe("board:b-2");
  });

  it("caches nothing when it cannot tell which board this is", async () => {
    expect(await snapshotCacheKey({ token: "" })).toBeNull();
    expect(await snapshotCacheKey({ token: "", boardId: null })).toBeNull();
  });
});
