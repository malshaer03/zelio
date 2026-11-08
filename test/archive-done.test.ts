import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const HOST = "127.0.0.1:7440";
const ORIGIN = `http://${HOST}`;

function setup() {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: 7440 });
  return { db, token, app };
}

function archive(app: ReturnType<typeof createApp>, token: string) {
  return app.request(`http://${HOST}/api/tickets/archive-done`, {
    method: "POST",
    headers: { host: HOST, origin: ORIGIN, "x-zelio-token": token },
  });
}

describe("archiving Complete", () => {
  it("takes done cards off the board and keeps their comments and runs", async () => {
    const { db, token, app } = setup();
    const landed = db.createTicket({ title: "Land the dark theme", state: "done" });
    const alsoLanded = db.createTicket({ title: "Cap the branch slug", state: "done" });
    const reviewing = db.createTicket({ title: "Still in review", state: "review" });
    db.addComment({ ticket_id: landed.id, type: "done", text: "Merged as #12." });
    db.startAgentRun(landed.id);

    const response = await archive(app, token);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ archived: 2 });

    // The board stops returning them; the rows and their records stay.
    expect(db.listTickets().map((ticket) => ticket.id)).toEqual([reviewing.id]);
    expect(db.getTicket(landed.id)?.archived_at).toBeTruthy();
    expect(db.getTicket(alsoLanded.id)?.archived_at).toBeTruthy();
    expect(db.listComments(landed.id)).toHaveLength(1);
    expect(db.latestAgentRun(landed.id)).not.toBeNull();

    const board = await app.request(`http://${HOST}/api/snapshot`, {
      headers: { host: HOST, "x-zelio-token": token },
    });
    const body = (await board.json()) as { tickets: Array<{ id: string; state: string }> };
    expect(body.tickets).toEqual([expect.objectContaining({ id: reviewing.id, state: "review" })]);
  });

  it("is a no-op with nothing completed, and leaves a review card where it is", async () => {
    const { db, token, app } = setup();
    const reviewing = db.createTicket({ title: "Still in review", state: "review" });

    const empty = await archive(app, token);

    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ archived: 0 });
    expect(db.listTickets().map((ticket) => ticket.id)).toEqual([reviewing.id]);

    const later = db.createTicket({ title: "Now complete", state: "done" });
    expect(await (await archive(app, token)).json()).toEqual({ archived: 1 });
    expect(db.getTicket(later.id)?.archived_at).toBeTruthy();
    expect((await (await archive(app, token)).json()).archived).toBe(0);
  });
});
