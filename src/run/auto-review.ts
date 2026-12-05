import { boundedText, fencedOr, lastJsonObject, listed, readOnlyAnswer } from "./consult.js";
import type { ThinkingLevel } from "./thinking.js";
import type { AgentRuntime } from "./types.js";

/**
 * The automatic review: once a verified ticket's checks pass, and before the
 * board commits and publishes it, a read-only reviewer asks the one question
 * the checks cannot answer — does this give the person what they asked for?
 *
 * Checks prove what they test. A card whose test already passed before the
 * change, or a developer that met the letter of acceptance and missed the
 * screenshot, sails through them; the person was the first to notice. The
 * review moves that judgement ahead of the person, and its findings go back to
 * the developer the way a failed check does.
 */

export interface ReviewInput {
  ticketId: string;
  title: string;
  goal: string;
  outOfScope: string;
  acceptance: string;
  /** The card's context: the person's own words, the planner's decisions and facts. */
  context: string[];
  plan?: string | null;
  /** Absolute paths of the screenshots the person attached. */
  screenshots: string[];
  /** The ticket's diff against its base, already truncated by the caller. */
  diff: string;
  /** The merge-base the diff starts from, when the caller knows it. */
  diffBase?: string | null;
  /** 1-based: which automatic review on this ticket this is. */
  round: number;
  /** Findings from earlier rounds that sent the work back, oldest first. */
  earlier: string[];
  worktreePath: string;
  /**
   * "tests" when the developer has written only the tests and the review asks
   * whether they check what was asked; the default is the finished change.
   */
  focus?: "tests" | "result";
  /**
   * The tests were reviewed against the request before the change was built,
   * so the review of the result looks at what tests cannot show.
   */
  testsReviewed?: boolean;
}

export type ReviewVerdict =
  | { verdict: "pass"; summary: string }
  | { verdict: "changes"; findings: string }
  /** No usable answer, and why, so the board's note can say what went wrong. */
  | { verdict: "none"; reason: string };

export type ReviewConsultant = (input: ReviewInput) => Promise<ReviewVerdict | null>;

/** Automatic reviews that may send one ticket back before the person decides. */
export const MAX_AUTO_REVIEWS = 2;

const REVIEW_TIMEOUT_MS = 180_000;

/** Characters kept from each earlier round's findings. */
const EARLIER_MAX = 2000;

export const AUTO_REVIEW_PROMPT = `You are the reviewer on a Zelio board. The developer says a ticket is done and the board's checks pass. Checks prove only what they test; your job is the question they cannot answer: does this change give the person what they asked for? You are read-only: you can read and search the worktree, and you never edit files, run commands, commit, or move tickets.

You get what the person asked for in their own words (the "Original user intent" line among the card's facts), the screenshots they attached, the card's goal, acceptance and out of scope, the optional planner handoff, and the diff. Open every screenshot before you judge: when the person attached one, it is the clearest statement of what they want. Read the code the diff touches when you need to be sure of a behaviour. The packet names the commit the diff starts from: a line that came from the base branch belongs to the base, not to this ticket. A new file appears in the diff only by name, on its "Untracked:" line: open it, because it is usually where the new behaviour lives.

## Judge the code, not the claim

The developer's summary, test names and comments say what they meant to build. Read the code to see what they built. Compare it with the request clause by clause and look for three things:

- Missing: a part of the request or acceptance that is not built, or is claimed but not wired to anything a person can reach.
- Misunderstood: the right feature built the wrong way, the wrong problem solved, or a requirement replaced by a weaker stand-in (hidden instead of blocked, stored instead of applied).
- Broken: a bug this change introduces that the person would hit.

Independently identify existing workflows affected by the change and challenge the evidence that their normal transitions remain usable, even when acceptance omitted them. Missing affected-workflow evidence requires a "changes" finding; green checks or earlier test approval do not waive it.

When the change adds state that overrides or caches a saved or shared value, find every writer of that value and check that each one updates or clears the copy, including a write of the same value and a write after a failed save. A writer the copy ignores is a "changes" finding.

When the ticket is a bug, check that the fix changes the cause the code shows, not only the symptom: a debounce, delay, retry or hidden indicator that makes the symptom go away is a "changes" finding unless the ticket asked for it. Check too that a test reaches the bug the way a person does and would fail without the fix.

## What earns a finding

Send the ticket back only for something the developer would fix at once if they knew. A finding must be:

- introduced by this change, not already on the base branch;
- concrete: name the file and line, and the input, state or sequence that makes it fail. If you think the change breaks other code, name that code; "this might affect" is not a finding;
- real: you checked it against the code, and it does not rest on an assumption the ticket and the code do not support;
- not an intentional choice the ticket, plan or person asked for.

These are not findings: style, naming, and things you would have built differently; anything the type checker, linter or formatter catches; pre-existing problems; general wishes for more tests or validation beyond the affected-workflow evidence above. If you are not sure an issue is real, leave it out: a false finding costs a whole developer round.

Extra work the ticket did not ask for (a new option, abstraction, dependency or refactor) is a finding only when it changes behaviour the person relies on or puts their request at risk. Otherwise mention it in the summary.

## Decide

- "pass": the change delivers what the person asked for and what the acceptance describes. Style, naming, and extra polish you would like are not reasons to send it back; mention them in the summary at most.
- "changes": at least one finding qualifies. Write findings for the developer, most important first, each as one short paragraph: what is missing, misread or broken, where (file:line), when it happens, and what done looks like. Stay under 1500 characters in all.

If you reviewed this ticket before, your earlier findings are included: check each one against the new diff. Name only the ones still open, briefly, without restating them in full, and do not raise a new minor point to keep the ticket back.

Answer with exactly one fenced json block and nothing after it, one of:
{"verdict":"pass","summary":"..."}
{"verdict":"changes","findings":"..."}`;

/** The review of the tests alone, before any implementation exists. */
export const TEST_REVIEW_PROMPT = `You are the reviewer on a Zelio board. The developer has written only the tests for a ticket, before any implementation, and the board has seen them fail on the code as it is. Your job is to decide whether these tests check what the person asked for. You are read-only: you can read and search the worktree, and you never edit files, run commands, commit, or move tickets.

You get what the person asked for in their own words (the "Original user intent" line among the card's facts), the screenshots they attached, the card's goal ("Today / After / Done when"), acceptance and out of scope, and the tests. Open every screenshot before you judge.

Decide one thing:

Independently identify existing workflows affected by the change and challenge the evidence that their normal transitions remain usable, even when acceptance omitted them. Missing affected-workflow evidence requires a "changes" finding; green checks or earlier test approval do not waive it.

- "pass": each part of the goal's "Done when" and each acceptance criterion, including its failure case, is checked by at least one test that would fail if that part were missing. Style, naming and test layout are not reasons to send it back.
- Tests protecting existing behavior affected by the change are valid and may be required even when the person did not explicitly ask for them.
- "changes": a test imposes unrelated behavior the person did not ask for, misses part of what they asked for, lacks affected-workflow evidence, or could pass without the behaviour (it asserts nothing that matters, or mocks the very thing it should check). Write findings for the developer: which part of the request is not tested, or which test is wrong and what it should check instead, under 1500 characters.

If you reviewed these tests before, your earlier findings are included: check each one, and do not raise a new minor point to hold the tests back.

Answer with exactly one fenced json block and nothing after it, one of:
{"verdict":"pass","summary":"..."}
{"verdict":"changes","findings":"..."}`;

/** Said to the final review when the tests were reviewed first. */
const TESTS_REVIEWED_NOTE =
  "The tests were reviewed against the person's request before the change was built. Independently challenge affected-workflow evidence again: missing evidence that normal transitions remain usable requires a changes finding, even with earlier test approval or green checks. Look at what tests cannot show: does the result match the screenshots, did the change pass the tests honestly rather than by special-casing them, and did anything outside the ticket change.";

export function reviewPacket(input: ReviewInput): string {
  const earlier =
    input.earlier.length > 0
      ? [
          "",
          "Your earlier findings on this ticket (the developer was sent back with them):",
          ...input.earlier.flatMap((findings, index) => [
            `${index + 1}.`,
            findings.length > EARLIER_MAX ? `${findings.slice(0, EARLIER_MAX)}…` : findings,
          ]),
        ]
      : [];

  return [
    `Ticket ${input.ticketId}: ${input.title}`,
    input.focus === "tests"
      ? `This is test review ${input.round} on this ticket.`
      : `This is automatic review ${input.round} on this ticket.`,
    ...(input.testsReviewed && input.focus !== "tests" ? ["", TESTS_REVIEWED_NOTE] : []),
    ...earlier,
    "",
    "What the person asked for, and what the planner verified:",
    ...listed(input.context),
    "",
    "Screenshots the person attached (open each one):",
    ...listed(input.screenshots),
    "",
    "Goal:",
    input.goal,
    "",
    "Out of scope:",
    input.outOfScope,
    "",
    "Acceptance:",
    input.acceptance,
    "",
    "Planner handoff (guidance; verify it against code):",
    input.plan?.trim() || "No plan was attached to this ticket.",
    "",
    ...(input.diffBase
      ? [
          `Reviewed against ${input.diffBase}: \`git diff ${input.diffBase}...HEAD\`. Lines that came from the base branch are not this ticket's change.`,
          "",
        ]
      : []),
    input.focus === "tests" ? "The tests:" : "The change:",
    ...fencedOr(input.diff, "diff", "(no changes)"),
  ].join("\n");
}

/** Why an answer that readReviewVerdict refused is unusable, in a few words. */
export function unreadableReason(text: string): string {
  const record = lastJsonObject(text);
  if (!text.trim()) return "the reviewer returned an empty answer";
  if (!record) return `the answer had no JSON verdict (it ended: "${text.trim().slice(-160)}")`;
  if (record.verdict !== "pass" && record.verdict !== "changes") {
    return `the verdict was ${JSON.stringify(record.verdict ?? null)}, not "pass" or "changes"`;
  }
  const [field, max] = record.verdict === "pass" ? ["summary", 1500] : ["findings", 3000];
  const value = record[field];
  if (typeof value !== "string" || !value.trim()) return `the ${field} was empty`;
  return `the ${field} ran to ${value.trim().length} characters, over the ${max} limit`;
}

export function readReviewVerdict(text: string): ReviewVerdict | null {
  const record = lastJsonObject(text);
  if (!record) return null;
  if (record.verdict === "pass") {
    const summary = boundedText(record.summary, 1, 1500);
    return summary === null ? null : { verdict: "pass", summary };
  }
  if (record.verdict === "changes") {
    const findings = boundedText(record.findings, 1, 3000);
    return findings === null ? null : { verdict: "changes", findings };
  }
  return null;
}

/** One read-only review. Never throws; no usable answer is a "none" verdict with the reason. */
export async function consultReviewer(
  input: ReviewInput,
  options: {
    runtime: AgentRuntime;
    command?: string;
    model?: string;
    thinking?: ThinkingLevel;
    timeoutMs?: number;
  },
): Promise<ReviewVerdict | null> {
  let failure: string | null = null;
  const text = await readOnlyAnswer(input.worktreePath, reviewPacket(input), {
    runtime: options.runtime,
    systemPrompt: input.focus === "tests" ? TEST_REVIEW_PROMPT : AUTO_REVIEW_PROMPT,
    thinking: options.thinking ?? "high",
    timeoutMs: options.timeoutMs ?? REVIEW_TIMEOUT_MS,
    ...(options.command ? { command: options.command } : {}),
    ...(options.model ? { model: options.model } : {}),
    onFailure: (reason) => {
      failure = `the reviewer ${reason}`;
    },
  });
  const verdict = text === null ? null : readReviewVerdict(text);
  if (verdict) return verdict;
  return { verdict: "none", reason: failure ?? unreadableReason(text ?? "") };
}
