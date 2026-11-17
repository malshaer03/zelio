import { describe, expect, it, vi } from "vitest";

import { createTunnelClient, type TunnelSocket } from "../src/cloud/tunnel.js";
import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

function setup() {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: PORT, build: "build-1", runtime: idleRuntime() });
  return { db, token, app };
}

async function* idleEvents() {
  yield { type: "settled" as const };
  yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
}

function idleRuntime() {
  return {
    spawn() {
      return { aborted: false, abort() {}, events: idleEvents() };
    },
  };
}

function local(
  app: ReturnType<typeof setup>["app"],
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

class FakeSocket implements TunnelSocket {
  readonly sent: Array<Record<string, unknown>> = [];
  private openListener: (() => void) | null = null;
  private messageListener: ((data: string) => void) | null = null;
  private closeListener: (() => void) | null = null;
  private errorListener: ((error: Error) => void) | null = null;
  private closed = false;

  send(data: string): void {
    if (this.closed) return;
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closeListener?.();
  }

  onOpen(listener: () => void): void {
    this.openListener = listener;
  }

  onMessage(listener: (data: string) => void): void {
    this.messageListener = listener;
  }

  onClose(listener: () => void): void {
    this.closeListener = listener;
  }

  onError(listener: (error: Error) => void): void {
    this.errorListener = listener;
  }

  open(): void {
    this.openListener?.();
  }

  receive(frame: unknown): void {
    this.messageListener?.(JSON.stringify(frame));
  }

  fail(error: Error): void {
    this.errorListener?.(error);
  }

  responses(): Array<Record<string, unknown>> {
    return this.sent.filter((frame) => frame.t === "res");
  }
}

function tunnel(
  app: ReturnType<typeof setup>["app"],
  options: {
    dial?: () => TunnelSocket;
    boardId?: string;
    heartbeatMs?: number;
    reconnectBaseMs?: number;
    app?: { fetch(request: Request): Response | Promise<Response> };
  } = {},
) {
  const sockets: FakeSocket[] = [];
  const dial = () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket;
  };
  const client = createTunnelClient({
    boardId: options.boardId ?? "board-1",
    build: "build-1",
    secret: "secret-1",
    port: PORT,
    url: "wss://relay.test/tunnel/board-1",
    app: options.app ?? app,
    dial: options.dial ?? dial,
    heartbeatMs: options.heartbeatMs ?? 60_000,
    reconnectBaseMs: options.reconnectBaseMs ?? 10,
    reconnectMaxMs: 50,
    random: () => 0.5,
    log: { log() {}, warn() {} },
  });
  return { client, sockets };
}

function createTicketRequest(id: string) {
  return {
    t: "req" as const,
    id,
    method: "POST",
    path: "/api/tickets",
    headers: { "content-type": "application/json", "idempotency-key": "create-1" },
    body: JSON.stringify({ title: "Only once" }),
  };
}

async function waitForResponse(socket: FakeSocket, id: string) {
  return vi.waitFor(
    () => {
      const found = socket.responses().find((frame) => frame.id === id);
      if (!found) throw new Error(`no response for ${id}`);
      return found;
    },
    { timeout: 15_000, interval: 10 },
  );
}

describe("tunnel principal", () => {
  it("answers an allowlisted read without a shell token", async () => {
    const { app, db } = setup();
    db.createTicket({ title: "Ship it" });
    const { client, sockets } = tunnel(app);

    client.start();
    sockets[0]?.open();
    sockets[0]?.receive({
      t: "req",
      id: "r1",
      method: "GET",
      path: "/api/snapshot",
      headers: { accept: "application/json" },
    });

    const answer = await waitForResponse(sockets[0] as FakeSocket, "r1");
    expect(answer.status).toBe(200);
    expect(JSON.parse(String(answer.body))).toMatchObject({ rev: 1 });
    client.stop();
  });

  it("refuses a non-allowlisted write before the app sees it", async () => {
    const { app } = setup();
    const seen: string[] = [];
    const { client, sockets } = tunnel(app, {
      app: {
        fetch(request) {
          seen.push(`${request.method} ${new URL(request.url).pathname}`);
          return Response.json({ ok: true });
        },
      },
    });

    client.start();
    sockets[0]?.open();
    sockets[0]?.receive({
      t: "req",
      id: "r2",
      method: "POST",
      path: "/api/cloud/pair",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    const answer = await waitForResponse(sockets[0] as FakeSocket, "r2");
    expect(answer.status).toBe(403);
    expect(JSON.parse(String(answer.body))).toMatchObject({ code: "forbidden" });
    expect(seen).toEqual([]);
    // A paired phone may merge (#220), so merge is allowlisted and reaches the app.
    sockets[0]?.receive({
      t: "req",
      id: "r3",
      method: "POST",
      path: "/api/tickets/T-1/merge",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "squash", headSha: "abc1234" }),
    });
    const merge = await waitForResponse(sockets[0] as FakeSocket, "r3");
    expect(merge.status).toBe(200);
    expect(seen).toEqual(["POST /api/tickets/T-1/merge"]);
    client.stop();
  });

  it("does not let a spoofed x-zelio header establish a tunnel principal", async () => {
    const { app, token } = setup();
    const anonymous = await local(app, "/api/me", undefined, { "x-zelio-tunnel": "board-1" });
    expect(anonymous.status).toBe(401);

    const own = await local(app, "/api/me", token, { "x-zelio-tunnel": "board-1" });
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ principal: { kind: "local" } });
  });

  it("strips inbound x-zelio-* headers instead of forwarding them", async () => {
    const { app } = setup();
    const seen: Array<string | undefined> = [];
    const { client, sockets } = tunnel(app, {
      app: {
        fetch(request) {
          seen.push(request.headers.get("x-zelio-token") ?? undefined);
          seen.push(request.headers.get("x-zelio-ticket-token") ?? undefined);
          return Response.json({ ok: true });
        },
      },
    });

    client.start();
    sockets[0]?.open();
    sockets[0]?.receive({
      t: "req",
      id: "r3",
      method: "GET",
      path: "/api/tickets",
      headers: {
        "x-zelio-token": "stolen",
        "x-zelio-ticket-token": "stolen-too",
        accept: "application/json",
      },
    });

    await waitForResponse(sockets[0] as FakeSocket, "r3");
    expect(seen).toEqual([undefined, undefined]);
    client.stop();
  });

  it("reports the tunnel principal and its capabilities", async () => {
    const { app } = setup();
    const { client, sockets } = tunnel(app);
    client.start();
    sockets[0]?.open();
    sockets[0]?.receive({ t: "req", id: "r4", method: "GET", path: "/api/me" });

    const answer = await waitForResponse(sockets[0] as FakeSocket, "r4");
    const body = JSON.parse(String(answer.body)) as {
      principal: { kind: string; boardId: string };
      capabilities: string[];
    };
    expect(body.principal).toEqual({ kind: "tunnel", boardId: "board-1" });
    expect(body.capabilities).toContain("comment:write");
    expect(body.capabilities).not.toContain("cloud:pair");
    client.stop();
  });

  it("tells the Mac who is signed in, and never a phone", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const account = {
      id: "user-1",
      name: "Test Person",
      email: "person@example.test",
      avatarUrl: "https://avatars.example/zelio.png",
    };
    const app = createApp({
      db,
      token,
      port: PORT,
      build: "build-1",
      runtime: idleRuntime(),
      account: async () => account,
    });
    const own = await local(app, "/api/account", token);
    expect(own.headers.get("cache-control")).toBe("no-store");
    expect(await own.json()).toEqual({ account });

    const { client, sockets } = tunnel(app);
    client.start();
    sockets[0]?.open();
    sockets[0]?.receive({ t: "req", id: "r5", method: "GET", path: "/api/account" });
    const answer = await waitForResponse(sockets[0] as FakeSocket, "r5");
    expect(answer.status).toBe(403);
    expect(String(answer.body)).not.toContain("person@example.test");
    client.stop();
  });

  it("answers no account when the board is signed out", async () => {
    const token = generateToken();
    const app = createApp({
      db: new ZelioDb(":memory:"),
      token,
      port: PORT,
      build: "build-1",
      runtime: idleRuntime(),
      account: async () => null,
    });
    expect(await (await local(app, "/api/account", token)).json()).toEqual({ account: null });
  });

  it("refuses the agent-token door even though it sits before the auth middleware", async () => {
    const { app, db } = setup();
    const ticket = db.createTicket({ title: "Agent door" });
    const { client, sockets } = tunnel(app);
    client.start();
    sockets[0]?.open();
    sockets[0]?.receive({
      t: "req",
      id: "r5",
      method: "POST",
      path: `/api/tickets/${ticket.id}/status`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: "review" }),
    });

    const answer = await waitForResponse(sockets[0] as FakeSocket, "r5");
    expect(answer.status).toBe(403);
    expect(db.getTicket(ticket.id)?.state).toBe("proposed");
    client.stop();
  });
});

describe("snapshot and revisions", () => {
  it("returns a 304 for an unchanged snapshot and a new ETag after a write", async () => {
    const { app, db, token } = setup();
    const first = await local(app, "/api/snapshot", token);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(await first.json()).toMatchObject({ rev: 0, tickets: [] });

    const unchanged = await local(app, "/api/snapshot", token, { "if-none-match": etag ?? "" });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");

    db.createTicket({ title: "A new card" });
    const changed = await local(app, "/api/snapshot", token, { "if-none-match": etag ?? "" });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
    expect(await changed.json()).toMatchObject({ rev: 1 });
  });

  it("reports the build hash for version skew checks", async () => {
    const { app, token } = setup();
    const response = await local(app, "/api/version", token);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ protocol: 1, build: "build-1" });
  });
});

describe("idempotency", () => {
  it("replays the first answer for a duplicate key", async () => {
    const { app, db } = setup();
    const { client, sockets } = tunnel(app);
    client.start();
    sockets[0]?.open();

    sockets[0]?.receive(createTicketRequest("k1"));
    const first = await waitForResponse(sockets[0] as FakeSocket, "k1");
    expect(first.status).toBe(201);
    const created = JSON.parse(String(first.body)) as { ticket: { id: string } };

    sockets[0]?.receive(createTicketRequest("k2"));
    const second = await waitForResponse(sockets[0] as FakeSocket, "k2");
    expect(second.status).toBe(201);
    expect(JSON.parse(String(second.body))).toEqual(JSON.parse(String(first.body)));
    expect(db.listTickets()).toHaveLength(1);
    expect(db.listTickets()[0]?.id).toBe(created.ticket.id);
    client.stop();
  });

  it("requires a key on tunnel writes", async () => {
    const { app } = setup();
    const { client, sockets } = tunnel(app);
    client.start();
    sockets[0]?.open();
    sockets[0]?.receive({
      t: "req",
      id: "n1",
      method: "POST",
      path: "/api/tickets",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "No key" }),
    });

    const answer = await waitForResponse(sockets[0] as FakeSocket, "n1");
    expect(answer.status).toBe(400);
    expect(JSON.parse(String(answer.body))).toMatchObject({
      code: "idempotency_key_required",
    });
    client.stop();
  });

  it("refuses a key reused for a different route", async () => {
    const { app, db } = setup();
    const ticket = db.createTicket({ title: "Comment target" });
    const { client, sockets } = tunnel(app);
    client.start();
    sockets[0]?.open();

    sockets[0]?.receive({
      t: "req",
      id: "d1",
      method: "POST",
      path: `/api/tickets/${ticket.id}/comments`,
      headers: { "content-type": "application/json", "idempotency-key": "same-key" },
      body: JSON.stringify({ text: "first" }),
    });
    const first = await waitForResponse(sockets[0] as FakeSocket, "d1");
    expect(first.status).toBe(201);

    sockets[0]?.receive({
      t: "req",
      id: "d2",
      method: "POST",
      path: `/api/tickets/${ticket.id}/transition`,
      headers: { "content-type": "application/json", "idempotency-key": "same-key" },
      body: JSON.stringify({ to: "todo" }),
    });
    const second = await waitForResponse(sockets[0] as FakeSocket, "d2");
    expect(second.status).toBe(409);
    expect(JSON.parse(String(second.body))).toMatchObject({ code: "idempotency_key_reused" });
    client.stop();
  });
});

describe("tunnel transport", () => {
  it("survives the socket dropping mid-request", async () => {
    let release: (() => void) | undefined;
    const fetch = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(Response.json({ ok: true }));
      });

    const { client, sockets } = tunnel(undefined as never, {
      app: { fetch },
    });
    client.start();
    sockets[0]?.open();
    sockets[0]?.receive({ t: "req", id: "slow", method: "GET", path: "/api/snapshot" });

    // The answer is still in flight when the socket disappears.
    sockets[0]?.close();
    release?.();

    await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(1), {
      timeout: 15_000,
      interval: 10,
    });

    sockets[1]?.open();
    sockets[1]?.receive({ t: "req", id: "after", method: "GET", path: "/api/version" });
    // The new socket is a healthy connection; the old answer is simply gone.
    await vi.waitFor(() => expect(client.connected()).toBe(true), {
      timeout: 15_000,
      interval: 10,
    });
    client.stop();
  });

  it("splits a large answer into frames that all fit a message", async () => {
    const large = "x".repeat(200 * 1024);
    const { client, sockets } = tunnel(undefined as never, {
      app: {
        fetch: () => Response.json({ data: large }),
      },
    });
    client.start();
    sockets[0]?.open();
    sockets[0]?.receive({ t: "req", id: "big", method: "GET", path: "/api/snapshot" });

    await vi.waitFor(
      () => {
        const frames = sockets[0]?.responses().filter((frame) => frame.id === "big") ?? [];
        expect(frames.length).toBeGreaterThan(1);
      },
      { timeout: 15_000, interval: 10 },
    );

    const frames = sockets[0]?.responses().filter((frame) => frame.id === "big") ?? [];
    const chunks = frames.toSorted((a, b) => Number(a.seq) - Number(b.seq));
    expect(chunks.at(-1)?.last).toBe(true);
    const body = chunks.map((frame) => String(frame.body)).join("");
    expect(JSON.parse(body)).toMatchObject({ data: large });
    for (const frame of chunks) {
      expect(Buffer.byteLength(String(frame.body), "utf8")).toBeLessThanOrEqual(256 * 1024);
    }
    client.stop();
  });
});

describe("background push nudges", () => {
  it("sends one frame naming the ticket and both states, next to the revision tick", () => {
    const { app } = setup();
    const { client, sockets } = tunnel(app);
    client.start();
    sockets[0]?.open();

    client.nudge({ ticketId: "T-7", title: "Move me", from: "in_progress", to: "review" });

    const frame = sockets[0]?.sent.find((item) => item.t === "nudge");
    expect(frame).toEqual({
      t: "nudge",
      at: expect.any(Number),
      ticketId: "T-7",
      title: "Move me",
      from: "in_progress",
      to: "review",
    });
    // The old keys survive: a cloud that ignores ticketId, title, from and to
    // still sends today's notification.
    expect(Object.keys(frame ?? {}).toSorted()).toEqual([
      "at",
      "from",
      "t",
      "ticketId",
      "title",
      "to",
    ]);
    client.stop();
  });
});
