import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app.js";
import { createTunnelClient, type TunnelSocket } from "../src/cloud/tunnel.js";

import {
  crossesPanel,
  nudgeTitle,
  watchPushNudges,
  type PushNudge,
} from "../src/cloud/push-nudge.js";
import { ZelioDb } from "../src/db/db.js";
import { STATES } from "../src/db/lifecycle.js";
import { isColumnMove } from "../src/web/lib/notifications.js";
import { createApi } from "../src/web/lib/api.js";

function newTicket(db: ZelioDb, title = "Move me"): string {
  return db.createTicket({
    title,
    goal: "A card moves.",
    out_of_scope: "Push content.",
    acceptance: "One nudge.",
    likely_files: ["src/cloud/push-nudge.ts"],
  }).id;
}

describe("planner question alerts", () => {
  it.each([
    { name: "local board", token: "secret", expected: "secret" },
    { name: "phone", token: "", expected: null },
  ])("sends the correct authentication for a $name", async ({ token, expected }) => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("x-zelio-token")).toBe(expected);
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    try {
      await createApi(token).plannerQuestion("conversation");
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { name: "enabled paired phone", result: { accepted: 1, failed: 0 }, status: 200 },
    { name: "no enabled phone or missing VAPID", result: { accepted: 0, failed: 0 }, status: 503 },
    {
      name: "expired subscription or rejected push",
      result: { accepted: 0, failed: 1 },
      status: 503,
    },
    { name: "partial delivery failure", result: { accepted: 1, failed: 1 }, status: 503 },
    { name: "invalid cloud result", result: { accepted: -1, failed: 0 }, status: 503 },
    {
      name: "cloud exception",
      result: { accepted: 0, failed: 0, error: "unavailable" },
      status: 503,
    },
    { name: "cloud acknowledgement timeout", result: null, status: 503 },
  ])("waits for cloud delivery result: $name", async ({ result, status }) => {
    const frames: unknown[] = [];
    let open = () => {};
    let receive = (_data: string) => {};
    const socket: TunnelSocket = {
      send: (data) => {
        const frame = JSON.parse(data);
        frames.push(frame);
        if (frame.t === "nudge" && result)
          receive(JSON.stringify({ t: "nudge-result", id: frame.id, ...result }));
      },
      close() {},
      onOpen: (listener) => {
        open = listener;
      },
      onClose() {},
      onMessage(listener) {
        receive = listener;
      },
      onError() {},
    };
    const client = createTunnelClient({
      url: "ws://test",
      boardId: "b",
      secret: "secret",
      build: "test",
      port: 7400,
      app: { fetch: () => new Response() },
      dial: async () => socket,
      plannerQuestionTimeoutMs: 20,
    });
    const db = new ZelioDb(":memory:");
    const session = db.newTaskConversation();
    db.setPlan(
      {
        reply: "Choose",
        cards: [],
        questions: [
          {
            id: "q",
            text: "Which?",
            derived: false,
            options: [{ id: "a", label: "A", cost: "", recommended: false }],
          },
        ],
      },
      session.id,
    );
    const app = createApp({
      db,
      token: "secret",
      port: 7400,
      phone: { pair: () => null, plannerQuestion: (id) => client.plannerQuestion(id) },
    });
    const request = () =>
      app.request("http://127.0.0.1:7400/api/orchestrator/planner-question", {
        method: "POST",
        headers: {
          host: "127.0.0.1:7400",
          origin: "http://127.0.0.1:7400",
          "x-zelio-token": "secret",
          "content-type": "application/json",
        },
        body: JSON.stringify({ conversationId: session.id }),
      });
    try {
      expect((await request()).status).toBe(503);
      client.start();
      await Promise.resolve();
      await Promise.resolve();
      open();
      const response = await request();
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual(
        status === 200
          ? { status: "accepted" }
          : {
              error: result
                ? expect.stringContaining("Phone alert unavailable")
                : "Phone alert unavailable: cloud did not confirm push delivery",
            },
      );
      expect(frames).toContainEqual(
        expect.objectContaining({
          t: "nudge",
          kind: "planner-question",
          conversationId: session.id,
        }),
      );
      db.setPlan(null, session.id);
      expect((await request()).status).toBe(409);
    } finally {
      client.stop();
      db.close();
    }
  });
});

/** Every pair the server can see must agree with the bell's five panels. */
describe("panel crossings", () => {
  it("matches the client's isColumnMove for every state pair", () => {
    for (const from of STATES) {
      for (const to of STATES) {
        expect(crossesPanel(from, to), `${from} → ${to}`).toBe(isColumnMove(from, to));
      }
    }
  });
});

describe("watchPushNudges", () => {
  it("says which ticket moved and where from and to", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db, "Move me");
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });

    const moves: PushNudge[] = [];
    watchPushNudges(db, (move) => moves.push(move));

    db.transition(ticket, "in_progress");
    db.transition(ticket, "review");
    expect(moves).toHaveLength(2);
    expect(moves[0]).toEqual({
      ticketId: ticket,
      title: "Move me",
      from: "queued",
      to: "in_progress",
    });
    expect(moves[1]).toEqual({
      ticketId: ticket,
      title: "Move me",
      from: "in_progress",
      to: "review",
    });
  });

  it("names the moved ticket's id, not the one next to it on the board", () => {
    const db = new ZelioDb(":memory:");
    const first = newTicket(db, "First");
    const second = newTicket(db, "Second");
    for (const ticket of [first, second]) {
      db.confirmTicket(ticket);
      db.transition(ticket, "queued", { profile: "developer" });
    }

    const moves: PushNudge[] = [];
    watchPushNudges(db, (move) => moves.push(move));

    db.transition(second, "in_progress");
    expect(moves.map((move) => move.ticketId)).toEqual([second]);
  });

  it("clips a long title to one line and leaves a 60-character one alone", () => {
    const db = new ZelioDb(":memory:");
    const long = newTicket(db, "L".repeat(61));
    const exact = newTicket(db, "E".repeat(60));
    const moves: PushNudge[] = [];
    watchPushNudges(db, (move) => moves.push(move));

    for (const ticket of [long, exact]) {
      db.confirmTicket(ticket);
      db.transition(ticket, "queued", { profile: "developer" });
    }
    // proposed → todo → queued stays in the To Do panel: no nudge either time.
    expect(moves).toEqual([]);

    for (const ticket of [long, exact]) db.transition(ticket, "in_progress");
    expect(moves.map((move) => move.title)).toEqual([`${"L".repeat(59)}…`, "E".repeat(60)]);
  });

  it("nudgeTitle keeps 60 characters and clips 61", () => {
    expect(nudgeTitle("A".repeat(60))).toBe("A".repeat(60));
    expect(nudgeTitle("A".repeat(61))).toBe(`${"A".repeat(59)}…`);
    expect(nudgeTitle("A".repeat(61))).toHaveLength(60);
  });

  it("nudges only when a card crosses a panel", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    let nudges = 0;
    watchPushNudges(db, () => (nudges += 1));

    // proposed → todo → queued all render in the same To Do panel.
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });
    expect(nudges).toBe(0);

    db.transition(ticket, "in_progress");
    expect(nudges).toBe(1);

    db.transition(ticket, "blocked", {
      blocker_kind: "needs_human",
      blocker_reason: "a human is needed",
    });
    expect(nudges).toBe(2);

    db.transition(ticket, "in_progress");
    db.transition(ticket, "review");
    expect(nudges).toBe(4);
  });

  it("nudges when a stalled run escalates a card to blocked", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });
    db.transition(ticket, "in_progress");

    let nudges = 0;
    watchPushNudges(db, () => (nudges += 1));

    // This is the transition RunManager.escalate() makes after the last attempt
    // ends without a status. Nothing in the web app caused it.
    db.transition(ticket, "blocked", {
      blocker_kind: "decision",
      blocker_reason: "the agent ended without reporting a status",
    });
    expect(nudges).toBe(1);
  });

  it("stays quiet for comments, deletions and a pre-existing board", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });
    db.transition(ticket, "in_progress");
    db.transition(ticket, "review");

    let nudges = 0;
    watchPushNudges(db, () => (nudges += 1));

    db.addComment({ ticket_id: ticket, type: "comment", text: "still looking" });
    expect(nudges).toBe(0);

    db.deleteTicket(ticket);
    expect(nudges).toBe(0);
  });

  it("never nudges for a cancelled card, which has no panel", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    let nudges = 0;
    watchPushNudges(db, () => (nudges += 1));

    db.transition(ticket, "cancelled");
    expect(nudges).toBe(0);
  });

  it("stops after the returned unsubscribe runs", () => {
    const db = new ZelioDb(":memory:");
    const ticket = newTicket(db);
    let nudges = 0;
    const stop = watchPushNudges(db, () => (nudges += 1));

    stop();
    db.confirmTicket(ticket);
    db.transition(ticket, "queued", { profile: "developer" });
    db.transition(ticket, "in_progress");
    expect(nudges).toBe(0);
  });
});
