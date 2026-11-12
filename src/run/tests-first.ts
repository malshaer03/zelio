import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import type { Comment } from "../db/db.js";

/**
 * Tests first. A verified ticket's developer first writes only the tests; the
 * board checks they touch nothing else and fail on the code as it is, the
 * reviewer reads them against the person's request, and the board commits them.
 * Only then does the developer implement, against tests it may add to but not
 * weaken.
 *
 * The order is the point. A developer that writes the code and the tests
 * together writes tests for what it understood; a misreading caught at the test
 * review costs a test file, not an implementation.
 */

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;

/** Test reviews that may send the tests back before the board approves them anyway. */
export const MAX_TEST_REVIEWS = 2;

/** How the approval comment starts; the commit and files follow, and later runs read them back. */
export const TESTS_APPROVED_PREFIX = "Tests approved at ";

/** How a test review that sent the tests back starts its comment; the count reads it. */
export const TEST_REVIEW_HEADING = "Test review: the tests do not yet check what was asked.";

export const TESTS_FIRST_PROMPT = `## Tests first

This ticket is built tests first. In this turn write only the tests: at least one test for each part of the goal's "Done when" and for each acceptance criterion, including its failure case, in the files the Verify commands run. Each test must fail on the code as it is now, because the change does not exist yet. Do not change any file other than tests in this turn. End your turn when the tests are written: the board runs them, a reviewer checks them against the person's request, and then you implement.`;

export const TESTS_MISSING_PROMPT =
  'This turn is for tests only, and no test file changed. Write the tests for the goal\'s "Done when" and the acceptance in the files the Verify commands run, then end your turn. Do not implement the change yet.';

export const TESTS_PASS_ALREADY_PROMPT =
  "Your tests pass on the code as it is, before any change, so they do not test what the ticket asks for. Make them check the behaviour the ticket adds, so they fail now, then end your turn. Do not implement the change yet.";

export const TEST_REVIEW_CHANGES_PROMPT =
  "The reviewer read your tests against the person's request and found they do not yet check what was asked. Change the tests only, as the findings below say, then end your turn. Do not implement the change yet.";

export function testsOnlyPrompt(files: string[]): string {
  return `This turn is for tests only, but these files outside tests changed: ${files.join(", ")}. Take those changes back out, keep the tests, and end your turn. You implement after the tests are approved.`;
}

export function implementPrompt(sha: string, files: string[]): string {
  return `## Implement against the approved tests

The board ran your tests, they fail on the code as it is, and the review approved them. They are committed at ${sha.slice(0, 7)}: ${files.join(", ")}. Now implement the ticket so they pass. Do not change or delete lines in these test files; add new tests if you need more. End your turn when the Verify commands pass.`;
}

export function testsChangedPrompt(files: string[]): string {
  return `You changed or deleted lines in the approved tests: ${files.join(", ")}. Put those lines back as they were approved; add new tests instead of changing approved ones. Then end your turn.`;
}

/** The comment that records the approval: the commit and the test files, readable by later runs. */
export function approvalComment(sha: string, files: string[]): string {
  return `${TESTS_APPROVED_PREFIX}${sha}: ${files.join(", ")}. The developer now makes them pass without weakening them.`;
}

/** The ticket's approved tests, from the board's approval comment, or null before approval. */
export function approvedTests(
  comments: readonly Comment[],
): { sha: string; files: string[] } | null {
  const comment = comments.findLast(
    (item) => item.author === "zelio" && item.text.startsWith(TESTS_APPROVED_PREFIX),
  );
  if (!comment) return null;
  const match = /^Tests approved at ([0-9a-f]{7,64}): (.+?)\. The developer/.exec(comment.text);
  if (!match?.[1] || !match[2]) return null;
  return { sha: match[1], files: match[2].split(", ").filter(Boolean) };
}

/**
 * The approved test files that lost lines since `sha`: a changed line, a
 * deleted line, or a deleted file. Additions are fine. Never throws; a file it
 * cannot judge is reported, because the approval is what is being protected.
 */
export async function weakenedTests(cwd: string, sha: string, files: string[]): Promise<string[]> {
  if (files.length === 0) return [];
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", cwd, "diff", "--numstat", sha, "--", ...files],
      { timeout: GIT_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 },
    );
    return String(stdout)
      .split("\n")
      .map((line) => line.split("\t"))
      .filter(([, removed, path]) => path && (removed === "-" || Number(removed) > 0))
      .map(([, , path]) => path as string);
  } catch {
    return files;
  }
}

/**
 * What the test reviewer reads: the tracked test files' diff against the base,
 * and every new test file in full. The board's usual diff names new files only,
 * and here the new files are the whole point.
 */
export async function testsDiff(
  cwd: string,
  mergeBase: string,
  files: string[],
  maxChars = 12_000,
): Promise<string> {
  const tracked = await execFileAsync("git", ["-C", cwd, "ls-files", "-z", "--", ...files], {
    timeout: GIT_TIMEOUT_MS,
  }).then(
    ({ stdout }) => new Set(String(stdout).split("\0").filter(Boolean)),
    () => new Set<string>(),
  );
  const parts: string[] = [];
  const changed = files.filter((file) => tracked.has(file));
  if (changed.length > 0) {
    const diff = await execFileAsync("git", ["-C", cwd, "diff", mergeBase, "--", ...changed], {
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024,
    }).then(
      ({ stdout }) => String(stdout),
      () => "",
    );
    if (diff.trim()) parts.push(diff.trimEnd());
  }
  const created = files.filter((file) => !tracked.has(file));
  const contents = await Promise.all(
    created.map((file) => readFile(join(cwd, file), "utf8").catch(() => null)),
  );
  created.forEach((file, index) => {
    const content = contents[index];
    if (content !== null && content !== undefined)
      parts.push(`New file ${file}:\n${content.trimEnd()}`);
  });
  const text = parts.join("\n\n");
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n… (truncated)` : text;
}
