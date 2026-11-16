/**
 * The ticket state machine — the rules that must live in code, not in docs.
 *
 * proposed ─confirm→ todo ─allocate→ queued ─start→ in_progress
 *                                                     ├→ blocked ─unblock→ in_progress
 *                                                     ├→ review ─approve→ done
 *                                                     │         └send back→ in_progress
 *                                                     ├→ cancelled
 *                                                     └→ handed_off ─→ review | blocked | in_progress
 *
 * `handed_off` is the person taking the ticket into their own terminal agent:
 * the board's run stops and the board never starts one there, so the only
 * writer is the agent they resumed. Blocked and Review can be handed off too.
 *
 * Everything else is refused. A board that can drift from reality is worse than
 * no board, so illegal transitions are an error, not a no-op.
 */

export const STATES = [
  "proposed",
  "todo",
  "queued",
  "in_progress",
  "blocked",
  "review",
  "done",
  "cancelled",
  "handed_off",
] as const;

export type State = (typeof STATES)[number];

const TRANSITIONS: Record<State, readonly State[]> = {
  proposed: ["todo", "cancelled"],
  todo: ["queued", "cancelled"],
  queued: ["in_progress", "cancelled"],
  in_progress: ["blocked", "review", "cancelled", "handed_off"],
  blocked: ["in_progress", "cancelled", "handed_off"],
  review: ["in_progress", "done", "cancelled", "handed_off"],
  done: [],
  cancelled: [],
  handed_off: ["review", "blocked", "in_progress", "cancelled"],
};

import type { VerifyCheck } from "./db.js";

/** Fields that must be present before a proposed card can become a real ticket. */
export interface SpecFields {
  goal: string;
  out_of_scope: string;
  acceptance: string;
  likely_files: readonly string[];
  /**
   * Facts the planner verified that the developer would otherwise have to
   * rediscover. Optional: a card can be complete without any surprising facts.
   */
  context?: readonly string[];
  /** Optional detailed planner handoff, separate from the ticket summary. */
  plan?: string | null;
  /** Commands the board runs after the developer's turn; optional, like context. */
  verify?: readonly VerifyCheck[];
}

export interface SpecCheck {
  ok: boolean;
  missing: Array<keyof SpecFields>;
}

/**
 * The gate from PLAN.md §3: "ready" means the spec is checkable, not that it
 * reads well. A partial spec turns into work an agent invents, so it's refused
 * here rather than discovered at review.
 */
export function checkSpec(spec: Partial<SpecFields>): SpecCheck {
  const missing: Array<keyof SpecFields> = [];
  if (!spec.goal?.trim()) missing.push("goal");
  if (!spec.out_of_scope?.trim()) missing.push("out_of_scope");
  if (!spec.acceptance?.trim()) missing.push("acceptance");
  if (!spec.likely_files?.length) missing.push("likely_files");
  return { ok: missing.length === 0, missing };
}

export class TransitionError extends Error {
  constructor(
    readonly from: State,
    readonly to: State,
    reason: string,
  ) {
    super(`${from} → ${to}: ${reason}`);
    this.name = "TransitionError";
  }
}

export function canTransition(from: State, to: State): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Someone asking for a start that can't happen should be told why, not ignored.
 * These are the messages the API returns.
 */
export function describeRefusal(from: State, to: State): string {
  if (from === to) return `ticket is already ${from}`;
  if (
    to === "in_progress" &&
    from !== "queued" &&
    from !== "blocked" &&
    from !== "review" &&
    from !== "handed_off"
  ) {
    return "only a queued ticket can start";
  }
  if (from === "done" || from === "cancelled") return `${from} is final`;
  if (to === "handed_off") return "only a started ticket can be handed off";
  return `cannot go from ${from} to ${to}`;
}

/** The part of a comment the evidence gate reads. */
export interface EvidenceComment {
  type: string;
  text: string;
}

export interface ReviewEvidence {
  ok: boolean;
  /** Why a review was refused, or what the reviewer should know when it passed. */
  note?: string;
}

export interface VerificationOutcome {
  command: string;
  outcome: "passed" | "failed" | "skipped" | "not_run";
  acceptance: "verified" | "unverified";
}

/**
 * A done comment is required as a human-readable report, but Review is gated by
 * explicit evidence recorded for the active run, not by the comment's prose.
 */
const VERIFY_COMMAND_RE =
  /\b(?:npm|pnpm|yarn|bun|node\s+--test|pytest|cargo\s+(?:test|check)|go\s+test|swift\s+test|xcodebuild|tsc|eslint|vitest|playwright|curl|gh|make|docker)\b/i;

/**
 * `review` is a claim that acceptance was checked. The done comment is the only
 * durable record of that check, so the board refuses a review with no command
 * or explicit "none" in it. `none` passes but leaves a note for the reviewer:
 * a copy change has no command, and the person still has to decide.
 */
export function reviewEvidence(
  comments: readonly EvidenceComment[],
  evidence?: VerificationOutcome,
): ReviewEvidence {
  const done = comments.toReversed().find((comment) => comment.type === "done");
  if (!done) {
    return {
      ok: false,
      note: "review needs a done comment with a Verification: line; none was recorded",
    };
  }

  const match = done.text.match(/\bverification\s*:\s*([^\n]+)/i);
  if (!match) {
    return {
      ok: false,
      note: "the done comment needs a Verification: <command> line (or Verification: none — <reason>)",
    };
  }

  const value = match[1]?.trim() ?? "";
  if (!value) {
    return {
      ok: false,
      note: "the Verification: line is empty; name the command or say none and why",
    };
  }
  if (/^none\b/i.test(value)) {
    return {
      ok: false,
      note: "Verification: none cannot satisfy the current-run review evidence requirement",
    };
  }
  if (!VERIFY_COMMAND_RE.test(value)) {
    return {
      ok: false,
      note: "the Verification: line must name a command (for example `pnpm test ...`) or `none — <reason>`",
    };
  }
  if (!evidence || !evidence.command.trim() || evidence.outcome !== "passed") {
    return { ok: false, note: "current run has no passed verification command" };
  }
  if (evidence.acceptance !== "verified") {
    return { ok: false, note: "current run has not verified behavioral acceptance" };
  }
  if (!value.toLowerCase().includes(evidence.command.trim().toLowerCase())) {
    return { ok: false, note: "the done comment must name the command recorded for this run" };
  }
  return { ok: true };
}
