import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import {
  MAX_AUTO_REVIEWS,
  type ReviewConsultant,
  type ReviewInput,
  type ReviewVerdict,
} from "../src/run/auto-review.js";
import { REVIEW_CHANGES_HEADING } from "../src/run/manager.js";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import type { AgentRun, AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7486;
const HOST = `127.0.0.1:${PORT}`;
const fixture = join(process.cwd(), "test/fixtures/continuation-harness.mjs");
const made: string[] = [];
const runs: AgentRun[] = [];
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

afterEach(() => {
  for (const run of runs.splice(0)) run.abort();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// A check that passes as soon as the file exists, whatever it says: the case
// where the checks cannot tell finished work from a first draft.
const exists = { label: "State file exists", command: "test -f state.txt" };
// Each prompt in the session writes something new, so every round has work.
const writes = [
  { prompt: 1, path: "state.txt", content: "two menus\n" },
  { prompt: 2, path: "state.txt", content: "one menu\n" },
  { prompt: 3, path: "state.txt", content: "one menu, again\n" },
  { prompt: 4, path: "state.txt", content: "one menu, once more\n" },
];

/**
 * The board as a person runs it: createApp with a real pi-protocol harness
 * process in a real git worktree, and a fake reviewer that answers from
 * `verdicts` in order and records what it was shown.
 */
function setup(verdicts: (ReviewVerdict | null)[]) {
  const root = mkdtempSync(join(tmpdir(), "zelio-auto-review-"));
  made.push(root);
  const inRoot = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  inRoot("init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "a repository\n");
  // Tracked from the start, so the reviewer's diff carries what each round wrote.
  writeFileSync(join(root, "state.txt"), "draft\n");
  inRoot("add", "README.md", "state.txt");
  inRoot("commit", "-qm", "init");
  const originRoot = mkdtempSync(join(tmpdir(), "zelio-auto-review-origin-"));
  made.push(originRoot);
  const origin = join(originRoot, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  inRoot("remote", "add", "origin", origin);
  inRoot("push", "-q", "-u", "origin", "main");
  const ghDir = mkdtempSync(join(tmpdir(), "zelio-auto-review-gh-"));
  made.push(ghDir);
  const gh = join(ghDir, "gh");
  writeFileSync(gh, "#!/bin/sh\necho https://github.com/o/r/pull/9\n");
  chmodSync(gh, 0o755);

  const capture = join(root, "prompts.jsonl");
  const pi = new PiRpcRuntime({ command: fixture, timeoutMs: 15_000 });
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, spawnOptions = {}) {
      const run = pi.spawn(cwd, prompt, {
        ...spawnOptions,
        env: {
          ...spawnOptions.env,
          PI_CONTINUATION_MODE: "repeat",
          PI_CONTINUATION_CAPTURE: capture,
          PI_GATE_WRITES: JSON.stringify(writes),
          PI_GATE_VERIFY_COMMAND: exists.command,
        },
      });
      runs.push(run);
      return run;
    },
  };

  const reviews: ReviewInput[] = [];
  const queue = [...verdicts];
  const autoReview: ReviewConsultant = async (input) => {
    reviews.push(input);
    return queue.length > 0
      ? (queue.shift() ?? null)
      : { verdict: "changes", findings: "Still two menus." };
  };

  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    runtime,
    retryPolicy: { maxAttempts: 1 },
    mergePollMs: 0,
    ghCommand: gh,
    testsFirstEnabled: false,
    autoReview,
  });
  const ticket = db.createTicket({
    title: "Combine the pickers into one menu",
    goal: "One compact control picks the model and effort",
    out_of_scope: "Changes to other tickets",
    acceptance: "One control opens one menu",
    likely_files: ["state.txt"],
    context: ["Original user intent: i want them in one dropdown"],
    verify: [exists],
  });
  db.confirmTicket(ticket.id);
  db.transition(ticket.id, "queued", { profile: "developer" });

  const start = () =>
    app.request(`http://${HOST}/api/tickets/${ticket.id}/transition`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: `http://${HOST}`,
        "x-zelio-token": token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ to: "in_progress" }),
    });
  const prompts = () =>
    readFileSync(capture, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { message: string });
  const reviewerComments = () =>
    db.listComments(ticket.id).filter((comment) => comment.author === "reviewer");
  const notes = () =>
    db
      .listComments(ticket.id)
      .filter((comment) => comment.author === "zelio")
      .map((comment) => comment.text);
  return { db, ticket, start, prompts, reviews, reviewerComments, notes };
}

async function waitFor(check: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 15_000, interval: 10 });
}

describe("the automatic review stands between passing checks and Review", () => {
  it("sends findings back to the developer, then publishes once the review passes", async () => {
    const { db, ticket, start, prompts, reviews, reviewerComments } = setup([
      { verdict: "changes", findings: "Each picker still opens its own menu." },
      { verdict: "pass", summary: "One control, one menu, as the person asked." },
    ]);
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    // The checks passed on the first draft; the review is what sent it back.
    expect(reviews).toHaveLength(2);
    expect(reviews[0]?.round).toBe(1);
    expect(reviews[0]?.context).toEqual(["Original user intent: i want them in one dropdown"]);
    expect(reviews[0]?.diff).toContain("two menus");
    expect(reviews[1]?.round).toBe(2);
    expect(reviews[1]?.earlier).toEqual(["Each picker still opens its own menu."]);
    expect(reviews[1]?.diff).toContain("one menu");

    const sentBack = prompts()[1]?.message ?? "";
    expect(sentBack).toContain("the automatic review found that the work does not yet give");
    expect(sentBack).toContain("Before changing code, reproduce each finding");
    expect(sentBack).toContain(
      "## Review findings\n\nEach picker still opens its own menu.\n\nReviewed against ",
    );
    expect(sentBack).toContain("...HEAD` shows only this ticket's change.");
    expect(prompts()).toHaveLength(2);

    const comments = reviewerComments();
    expect(comments.map((comment) => comment.type)).toEqual(["review", "review"]);
    expect(
      comments[0]?.text.startsWith(
        `${REVIEW_CHANGES_HEADING}\n\nEach picker still opens its own menu.\n\nReviewed against `,
      ),
    ).toBe(true);
    expect(comments[0]?.text).toContain("...HEAD` shows only this ticket's change.");
    expect(comments[1]?.text).toBe(
      "Automatic review passed: One control, one menu, as the person asked.",
    );
    // Published only after the pass.
    expect(db.getTicket(ticket.id)?.pr_url).toBe("https://github.com/o/r/pull/9");
  }, 45_000);

  it("goes to Review for the person once the review has sent it back its limit", async () => {
    const { db, ticket, start, prompts, reviews, reviewerComments, notes } = setup([]);
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    expect(reviews).toHaveLength(MAX_AUTO_REVIEWS);
    expect(prompts()).toHaveLength(1 + MAX_AUTO_REVIEWS);
    expect(reviewerComments()).toHaveLength(MAX_AUTO_REVIEWS);
    expect(notes()).toContain(
      `The automatic review sent this ticket back ${MAX_AUTO_REVIEWS} times; it goes to Review for you to decide, with the last findings above.`,
    );
  }, 45_000);

  it("does not hold the ticket when the review gives no usable answer", async () => {
    const { db, ticket, start, prompts, reviews, reviewerComments, notes } = setup([null]);
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    expect(reviews).toHaveLength(1);
    expect(prompts()).toHaveLength(1);
    expect(reviewerComments()).toHaveLength(0);
    expect(notes()).toContain(
      "The automatic review gave no usable answer, so this ticket goes to Review unreviewed.",
    );
  }, 45_000);

  it("says why the review gave no usable answer when the reviewer knows", async () => {
    const { db, ticket, start, reviewerComments, notes } = setup([
      { verdict: "none", reason: "the reviewer exited with code 1: API Error: 529 overloaded" },
    ]);
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review");

    expect(reviewerComments()).toHaveLength(0);
    expect(notes()).toContain(
      "The automatic review gave no usable answer (the reviewer exited with code 1: API Error: 529 overloaded), so this ticket goes to Review unreviewed.",
    );
  }, 45_000);
});
