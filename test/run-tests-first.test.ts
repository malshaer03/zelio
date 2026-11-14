import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { ReviewConsultant, ReviewInput, ReviewVerdict } from "../src/run/auto-review.js";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import {
  TEST_REVIEW_HEADING,
  TESTS_APPROVED_PREFIX,
  TESTS_FIRST_PROMPT,
  TESTS_PASS_ALREADY_PROMPT,
} from "../src/run/tests-first.js";
import type { AgentRun, AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7479;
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

type Write = { prompt: number; path: string; content: string };

// The ticket's check runs the developer's test file; it fails until state.txt says ready.
const TEST = "grep -qx ready state.txt\n";
const test = (prompt: number, content = TEST): Write => ({
  prompt,
  path: "test/state.sh",
  content,
});
const code = (prompt: number): Write => ({ prompt, path: "state.txt", content: "ready\n" });

/**
 * The board as a person runs it, tests first on: a real harness process in a
 * real worktree whose writes per prompt are `writes`, and a fake reviewer that
 * answers the test review and the final review from separate queues.
 */
function setup(
  writes: Write[],
  verdicts: { tests?: ReviewVerdict[] } = {},
  testsFirstOverride: boolean | undefined = true,
) {
  const root = mkdtempSync(join(tmpdir(), "zelio-tests-first-run-"));
  made.push(root);
  const inRoot = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, encoding: "utf8" });
  inRoot("init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "a repository\n");
  // The fake developer writes into test/, which has to exist.
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "test", "README.md"), "tests live here\n");
  inRoot("add", "README.md", "test/README.md");
  inRoot("commit", "-qm", "init");
  const originRoot = mkdtempSync(join(tmpdir(), "zelio-tests-first-origin-"));
  made.push(originRoot);
  const origin = join(originRoot, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  inRoot("remote", "add", "origin", origin);
  inRoot("push", "-q", "-u", "origin", "main");
  const ghDir = mkdtempSync(join(tmpdir(), "zelio-tests-first-gh-"));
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
          PI_GATE_VERIFY_COMMAND: "sh test/state.sh",
        },
      });
      runs.push(run);
      return run;
    },
  };

  const reviews: ReviewInput[] = [];
  const testVerdicts = [...(verdicts.tests ?? [])];
  const autoReview: ReviewConsultant = async (input) => {
    reviews.push(input);
    if (input.focus === "tests") {
      return testVerdicts.shift() ?? { verdict: "pass", summary: "The tests check the request." };
    }
    return { verdict: "pass", summary: "It does what was asked." };
  };

  const db = new ZelioDb(":memory:");
  // The board default is off; this suite is about the tests-first workflow
  // itself, so it opts the board setting on unless a test wants the default.
  if (testsFirstOverride === true) db.setBoardSettings({ testsFirstEnabled: true });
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
    autoReview,
    testsFirstEnabled: testsFirstOverride,
  });
  const ticket = db.createTicket({
    title: "Write the state file",
    goal: "Today: no state file. After: it says ready. Done when: state.txt reads ready.",
    out_of_scope: "Changes to other tickets",
    acceptance: "state.txt reads ready",
    likely_files: ["state.txt"],
    context: ["Original user intent: the state file should say ready"],
    verify: [{ label: "State test", command: "sh test/state.sh" }],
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
      .map((line) => (JSON.parse(line) as { message: string }).message);
  const texts = () => db.listComments(ticket.id).map((comment) => comment.text);
  const trail = () =>
    `state ${db.getTicket(ticket.id)?.state}; comments: ${texts()
      .map((text) => text.replace(/\s+/g, " ").slice(0, 140))
      .join(" | ")}`;
  const subjects = () => {
    const branch = db.getTicket(ticket.id)?.branch ?? "";
    return inRoot("log", "--format=%s", `main..${branch}`).trim().split("\n");
  };
  const settings = (method = "GET", testsFirstEnabled?: boolean) =>
    app.request(`http://${HOST}/api/settings`, {
      method,
      headers: {
        host: HOST,
        "x-zelio-token": token,
        ...(testsFirstEnabled === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(testsFirstEnabled === undefined ? {} : { body: JSON.stringify({ testsFirstEnabled }) }),
    });
  return { db, ticket, start, prompts, reviews, texts, trail, subjects, settings };
}

async function waitFor(check: () => boolean, what: () => string): Promise<void> {
  await vi.waitFor(() => expect(check(), what()).toBe(true), { timeout: 15_000, interval: 10 });
}

describe("tests first: tests are written, checked and reviewed before the code", () => {
  it("approves failing, reviewed tests, then implements against them", async () => {
    const { db, ticket, start, prompts, reviews, texts, trail, subjects, settings } = setup([
      test(1),
      code(2),
    ]);
    const initialSettings = await settings();
    expect(
      ((await initialSettings.json()) as { settings: { testsFirstEnabled: boolean } }).settings
        .testsFirstEnabled,
    ).toBe(true);
    const savedSettings = await settings("PUT", true);
    expect(
      ((await savedSettings.json()) as { settings: { testsFirstEnabled: boolean } }).settings
        .testsFirstEnabled,
    ).toBe(true);
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review", trail);

    expect(prompts()[0]).toContain(TESTS_FIRST_PROMPT);
    expect(prompts()[1]).toContain("## Implement against the approved tests");
    expect(prompts()).toHaveLength(2);

    // The test review saw the new test file itself; the final review knew the
    // tests were already reviewed.
    expect(reviews.map((review) => review.focus ?? "result")).toEqual(["tests", "result"]);
    expect(reviews[0]?.diff).toContain(`New file test/state.sh:\n${TEST.trim()}`);
    expect(reviews[1]?.testsReviewed).toBe(true);

    expect(texts().some((text) => text.startsWith("Tests approved at "))).toBe(true);
    // The tests were committed on their own, before the implementation.
    expect(subjects().at(-1)).toBe("test: Write the state file");
  }, 45_000);

  it("sends back tests that already pass on the code as it is", async () => {
    const { db, ticket, start, prompts, trail } = setup([test(1, "true\n"), test(2), code(3)]);
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review", trail);

    expect(prompts()[1]).toContain(TESTS_PASS_ALREADY_PROMPT);
    expect(prompts()[2]).toContain("## Implement against the approved tests");
  }, 45_000);

  it("keeps the test phase to tests", async () => {
    // Code written alongside the tests is sent back every round; the fake
    // developer never takes it out, so the rounds run out and the ticket blocks.
    const { db, ticket, start, prompts, trail } = setup([test(1), code(1)]);
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "blocked", trail);

    expect(prompts()[1]).toContain("these files outside tests changed: state.txt");
    expect(prompts().join("\n")).not.toContain("## Implement against the approved tests");
  }, 45_000);

  it("sends tests back with the test review's findings before approving them", async () => {
    const findings = "Nothing checks that the file says ready; test -f passes on any content.";
    const { db, ticket, start, prompts, reviews, texts, trail } = setup(
      [test(1, "test -f state.txt\n"), test(2), code(3)],
      { tests: [{ verdict: "changes", findings }] },
    );
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review", trail);

    expect(prompts()[1]).toContain(`## Test review findings\n\n${findings}`);
    expect(texts()).toContain(`${TEST_REVIEW_HEADING}\n\n${findings}`);
    const testReviews = reviews.filter((review) => review.focus === "tests");
    expect(testReviews).toHaveLength(2);
    expect(testReviews[1]?.earlier).toEqual([findings]);
  }, 45_000);

  it("sends back an implementation that weakens the approved tests", async () => {
    const { db, ticket, start, prompts, trail } = setup([
      test(1),
      code(2),
      test(2, "true\n"),
      test(3),
    ]);
    expect((await start()).status).toBe(200);
    await waitFor(() => db.getTicket(ticket.id)?.state === "review", trail);

    // A shell test has no recognisable check line, so it is held line by line.
    expect(prompts()[2]).toContain(
      "These checks in the approved tests were removed, changed or switched off:\n\ntest/state.sh:\n- `grep -qx ready state.txt`",
    );
    expect(prompts()).toHaveLength(3);
  }, 45_000);
});

it("uses an API-saved off preference for the next run and skips test review", async () => {
  const { db, ticket, start, prompts, reviews, settings } = setup(
    [test(1), code(1)],
    {},
    undefined,
  );
  const approval = `${TESTS_APPROVED_PREFIX}0123456789abcdef: test/state.sh. The developer may now implement.`;
  db.addComment({ ticket_id: ticket.id, type: "system", author: "zelio", text: approval });
  const approvalsBefore = db
    .listComments(ticket.id)
    .filter((comment) => comment.text.startsWith(TESTS_APPROVED_PREFIX))
    .map((comment) => comment.text);
  const initial = await settings();
  expect(
    ((await initial.json()) as { settings: { testsFirstEnabled: boolean } }).settings
      .testsFirstEnabled,
  ).toBe(true);
  const saved = await settings("PUT", false);
  expect(
    ((await saved.json()) as { settings: { testsFirstEnabled: boolean } }).settings
      .testsFirstEnabled,
  ).toBe(false);

  expect((await start()).status).toBe(200);
  await waitFor(
    () => db.getTicket(ticket.id)?.state === "review",
    () => `state ${db.getTicket(ticket.id)?.state}`,
  );
  expect(prompts()).toHaveLength(1);
  expect(prompts()[0]).not.toContain(TESTS_FIRST_PROMPT);
  expect(prompts()[0]).not.toContain("Implement against the approved tests");
  expect(reviews.map((review) => review.focus ?? "result")).toEqual(["result"]);
  expect(reviews[0]?.testsReviewed).toBe(false);
  expect(
    db
      .listComments(ticket.id)
      .filter((comment) => comment.text.startsWith(TESTS_APPROVED_PREFIX))
      .map((comment) => comment.text),
  ).toEqual(approvalsBefore);
  expect(approvalsBefore).toEqual([approval]);
});
