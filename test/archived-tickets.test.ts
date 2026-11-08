import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;
const ARCHIVED_AT = "2026-11-08T09:00:00.000Z";

async function* idleEvents() {
  yield { type: "settled" as const };
  yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
}

/** A run that starts and settles immediately, so no process is ever spawned. */
function idleRuntime(): AgentRuntime {
  return {
    spawn() {
      return { aborted: false, abort() {}, events: idleEvents() };
    },
  };
}

/**
 * The write that empties Complete belongs to that column's own card. This puts
 * a row in the shape that write leaves behind — the column set, nothing else —
 * so the read path below is tested against the same record a person would get.
 */
function archiveRow(path: string, ticketId: string): void {
  const raw = new DatabaseSync(path);
  raw.prepare("UPDATE tickets SET archived_at = ? WHERE id = ?").run(ARCHIVED_AT, ticketId);
  raw.close();
}

describe("archived tickets", () => {
  let dir: string;
  let path: string;
  let db: ZelioDb;
  let token: string;
  let app: ReturnType<typeof createApp>;
  let liveId: string;
  let archivedId: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "zelio-archived-"));
    path = join(dir, "board.db");
    db = new ZelioDb(path);
    token = generateToken();
    app = createApp({ db, token, port: PORT, runtime: idleRuntime() });

    liveId = db.createTicket({
      title: "Still merged work",
      goal: "Stay on the board.",
      acceptance: "The card is in Complete.",
      state: "done",
    }).id;
    archivedId = db.createTicket({
      title: "Retired work",
      goal: "Keep the record after Complete archived it.",
      acceptance: "Reading it still works; moving it does not.",
      state: "done",
    }).id;
    archiveRow(path, archivedId);
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const get = (route: string) =>
    app.request(`http://${HOST}${route}`, {
      headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
    });

  it("keeps the archived row readable while leaving it off the board's card list", () => {
    expect(db.listTickets().map((ticket) => ticket.id)).toEqual([liveId]);

    const archived = db.listArchivedTickets();
    expect(archived.map((ticket) => ticket.id)).toEqual([archivedId]);
    expect(archived[0]).toMatchObject({
      title: "Retired work",
      goal: "Keep the record after Complete archived it.",
      acceptance: "Reading it still works; moving it does not.",
      archived_at: ARCHIVED_AT,
    });
    // The drawer reads one ticket by id, archived or not.
    expect(db.getTicket(archivedId)?.title).toBe("Retired work");
  });

  it("carries archived tickets in their own snapshot field, never in the board's list", async () => {
    const response = await get("/api/snapshot");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      tickets: Array<{ id: string }>;
      archived: Array<{ id: string; archived_at: string | null }>;
    };

    expect(body.tickets.map((ticket) => ticket.id)).toEqual([liveId]);
    expect(body.archived.map((ticket) => ticket.id)).toEqual([archivedId]);
    expect(body.archived[0]?.archived_at).toBe(ARCHIVED_AT);
  });

  it("keeps archived tickets off the phone board and serves one read-only by id", async () => {
    const board = await get("/api/mobile/board");
    const body = (await board.json()) as { tickets: Array<{ id: string }> };
    expect(body.tickets.map((ticket) => ticket.id)).toEqual([liveId]);

    const detail = await get(`/api/tickets/${archivedId}`);
    expect(detail.status).toBe(200);
    const payload = (await detail.json()) as { ticket: { title: string } };
    expect(payload.ticket.title).toBe("Retired work");
  });
});
