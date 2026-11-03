import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;

function setup() {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: PORT });
  return { db, token, app };
}

function ticket(db: ZelioDb, title: string) {
  return db.createTicket({
    title,
    goal: "One card per ticket",
    out_of_scope: "Touching another card",
    acceptance: "The card can be read without opening it",
    likely_files: ["src/web/components/ticket-card.tsx"],
  });
}

describe("the board-wide latest-run read", () => {
  it("returns one row per ticket, the most recent one", () => {
    const db = new ZelioDb(":memory:");
    const first = ticket(db, "First card");
    const second = ticket(db, "Second card");
    const untouched = ticket(db, "Nothing ran here");

    const older = db.startAgentRun(first.id);
    db.finishAgentRun(older.id, {
      state: "completed",
      exit_code: 0,
      git_status: "",
      git_diff: null,
      error: null,
      input_tokens: 900,
      output_tokens: 20,
    });

    // A later attempt on the same ticket must win, not the older row.
    const newer = db.startAgentRun(first.id, 2);
    db.finishAgentRun(newer.id, {
      state: "failed",
      exit_code: 1,
      git_status: "",
      git_diff: null,
      error: "boom",
      input_tokens: 12_345,
      output_tokens: 410,
    });

    const secondRun = db.startAgentRun(second.id);
    db.finishAgentRun(secondRun.id, {
      state: "completed",
      exit_code: 0,
      git_status: "",
      git_diff: null,
      error: null,
      input_tokens: 5,
      output_tokens: 6,
    });

    const runs = db.latestAgentRuns();

    expect(Object.keys(runs).toSorted()).toEqual([first.id, second.id].toSorted());
    expect(runs[first.id]).toMatchObject({
      id: newer.id,
      attempt: 2,
      input_tokens: 12_345,
      output_tokens: 410,
    });
    expect(runs[second.id]).toMatchObject({ id: secondRun.id, input_tokens: 5 });
    expect(runs[untouched.id]).toBeUndefined();
  });

  it("keeps a run that has not ended, so the card can say its duration is unknown", () => {
    const db = new ZelioDb(":memory:");
    const card = ticket(db, "Still running");
    const run = db.startAgentRun(card.id);

    expect(db.latestAgentRuns()[card.id]).toMatchObject({
      id: run.id,
      state: "running",
      ended_at: null,
      input_tokens: null,
      output_tokens: null,
    });
  });

  it("drops a deleted ticket's run with the ticket", () => {
    const db = new ZelioDb(":memory:");
    const card = ticket(db, "Gone soon");
    db.startAgentRun(card.id);
    db.deleteTicket(card.id);

    expect(db.latestAgentRuns()).toEqual({});
  });
});

describe("the latest-runs endpoint", () => {
  it("serves every card's stored run in one read", async () => {
    const { db, token, app } = setup();
    const card = ticket(db, "Read me");
    const other = ticket(db, "Read me too");
    const run = db.startAgentRun(card.id);
    db.finishAgentRun(run.id, {
      state: "completed",
      exit_code: 0,
      git_status: "",
      git_diff: null,
      error: null,
      input_tokens: 12_345,
      output_tokens: 410,
    });

    const response = await app.request(`http://${HOST}/api/runs/latest`, {
      headers: { "x-zelio-token": token },
    });
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      runs: Record<
        string,
        { id: string; input_tokens: number | null; output_tokens: number | null }
      >;
    };
    expect(body.runs[card.id]).toMatchObject({
      id: run.id,
      input_tokens: 12_345,
      output_tokens: 410,
    });
    expect(body.runs[other.id]).toBeUndefined();
  });

  it("refuses a request without the board token", async () => {
    const { app } = setup();
    const response = await app.request(`http://${HOST}/api/runs/latest`);

    expect(response.status).toBe(401);
  });
});
