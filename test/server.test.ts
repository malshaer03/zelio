import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken, loadOrCreateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

function setup() {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: PORT });
  return { db, token, app };
}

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

describe("local server guard", () => {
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
  it("pushes a ticket_created event over SSE", async () => {
    const { db, app, token } = setup();

    const response = await app.request(`http://${HOST}/api/events?t=${encodeURIComponent(token)}`, {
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
    while (!buffered.includes("event: ticket_created") && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
    }

    await reader.cancel();

    expect(buffered).toContain("event: ticket_created");
    expect(buffered).toContain("Add email digests");
  });
});

describe("turn status", () => {
  /**
   * The panel's status line is only as honest as this stream: it must carry the
   * label the tool event produced and then clear itself, or a finished turn
   * leaves "Reading app.ts" on screen forever.
   */
  it("streams the label a tool event produced, then clears it", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      // The status line is the subject; the index is noise here.
      index: async () => {
        throw new Error("git is missing");
      },
      plan: async (_messages, _brief, _draft, _board, onStatus) => {
        onStatus?.({ label: "Thinking", tool: null });
        onStatus?.({ label: "Reading src/server/app.ts", tool: "read" });
        return { reply: "ok", questions: [], cards: [] };
      },
    });

    const response = await app.request(`http://${HOST}/api/events?t=${encodeURIComponent(token)}`, {
      headers: { host: HOST, origin: ORIGIN },
    });
    expect(response.status).toBe(200);

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";

    // Subscribe before the turn starts, or the events land before anyone listens.
    while (!buffered.includes("event: hello")) {
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await reader.read();
      if (done) throw new Error("stream closed before hello");
      buffered += decoder.decode(value, { stream: true });
    }

    const turn = post(app, "/api/orchestrator/messages", token, { text: "read the app" });

    // The subscription opens with the status it already has (null between
    // turns), so wait for the tool's label and then for the null that follows
    // it, not for any null at all.
    const deadline = Date.now() + 5000;
    for (;;) {
      const label = buffered.indexOf("Reading src/server/app.ts");
      if (label >= 0 && buffered.indexOf('"status":null', label) > label) break;
      if (Date.now() > deadline) break;
      // oxlint-disable-next-line no-await-in-loop
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
    }

    await reader.cancel();
    expect((await turn).status).toBe(200);

    expect(buffered).toContain("event: turn_status");
    expect(buffered).toContain("Reading src/server/app.ts");
    // The turn's clock rides the status: a page that joins late still counts
    // the turn instead of restarting at zero.
    expect(buffered).toMatch(/"startedAt":\d+/);
    expect(buffered).toContain('"status":null');
  });
});
