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

The board ran your tests, they fail on the code as it is, and the review approved them. They are committed at ${sha.slice(0, 7)}: ${files.join(", ")}. Now implement the ticket so they pass. Every check in these tests (each expect or assert, each test case) has to stay as approved and keep running. If an approved test itself is broken (a type error, a race, a wrong fixture), fix that around its checks and say so in your reply. Add new tests if you need more. End your turn when the Verify commands pass and the board's other checks are green.`;
}

export function testsChangedPrompt(weakened: WeakenedTest[]): string {
  const listed = weakened
    .map(({ file, lines }) =>
      [`${file}:`, ...lines.slice(0, 8).map((line) => `- \`${line.slice(0, 200)}\``)].join("\n"),
    )
    .join("\n");
  return `These checks in the approved tests were removed, changed or switched off:\n\n${listed}\n\nPut them back as they were approved. You may fix what is around them (a type, a wait, a fixture, an import) and add new tests, but every approved check has to stay and run. Then end your turn.`;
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

/** An approved check that is no longer in its file, or a test switched off. */
export interface WeakenedTest {
  file: string;
  /** The approved check lines that are gone or changed, and any skip that was added. */
  lines: string[];
}

/**
 * A line that checks something: an assertion, or a test case being declared.
 * Approved tests may change around these (a type, a wait, a fixture), never
 * these themselves.
 */
const CHECK_LINE =
  /\b(expect|assert)\b|\b(it|test|describe)(\.(each|concurrent|sequential))?\s*\(|\bt\.(Error|Errorf|Fatal|Fatalf|Fail|FailNow)\(|\bself\.assert\w*\(|\.should\b/;

/** A test switched off or narrowed to one: the checks it holds no longer run. */
const SKIP_LINE =
  /\b(it|test|describe)\.(skip|only|todo)\b|\bx(it|describe|test)\s*\(|@pytest\.mark\.skip|\bt\.Skip\(/;

const normalise = (line: string) => line.trim().replace(/\s+/g, " ");

/** Each item with how often it occurs, so a check that was duplicated must stay duplicated. */
function counts(lines: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
  return map;
}

/**
 * The approved tests that lost a check since `sha`. Every approved check line
 * must still be in its file, word for word up to spacing; a new skip counts as
 * a lost check. Anything else may change: an approved test with a type error or
 * a race is fixed in place, not frozen broken. A file with no recognisable check
 * line (a shell script, say) is held line by line, because the board cannot
 * tell its checks from its setup. Never throws; a file it cannot read back is
 * reported, because the approval is what is being protected.
 */
export async function weakenedTests(
  cwd: string,
  sha: string,
  files: string[],
): Promise<WeakenedTest[]> {
  const results = await Promise.all(
    files.map(async (file): Promise<WeakenedTest | null> => {
      const approved = await execFileAsync("git", ["-C", cwd, "show", `${sha}:${file}`], {
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
      }).then(
        ({ stdout }) => String(stdout),
        () => null,
      );
      if (approved === null) return { file, lines: ["(the approved version could not be read)"] };
      const current = await readFile(join(cwd, file), "utf8").catch(() => "");

      const before = approved.split("\n").map(normalise).filter(Boolean);
      const after = current.split("\n").map(normalise).filter(Boolean);
      const checks = before.filter((line) => CHECK_LINE.test(line));
      const guarded = checks.length > 0 ? checks : before;
      const remaining = counts(after);
      const lost: string[] = [];
      for (const line of guarded) {
        const left = remaining.get(line) ?? 0;
        if (left > 0) remaining.set(line, left - 1);
        else lost.push(line);
      }
      const skipsBefore = counts(before.filter((line) => SKIP_LINE.test(line)));
      for (const line of after.filter((item) => SKIP_LINE.test(item))) {
        const left = skipsBefore.get(line) ?? 0;
        if (left > 0) skipsBefore.set(line, left - 1);
        else lost.push(line);
      }
      return lost.length > 0 ? { file, lines: lost } : null;
    }),
  );
  return results.filter((item): item is WeakenedTest => item !== null);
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
