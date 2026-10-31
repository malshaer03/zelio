/**
 * The ticket state machine — the rules that must live in code, not in docs.
 *
 * proposed ─confirm→ todo ─allocate→ queued ─start→ in_progress
 *                                                     ├→ blocked ─unblock→ in_progress
 *                                                     ├→ review ─approve→ done
 *                                                     │         └send back→ in_progress
 *                                                     └→ cancelled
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
] as const;

export type State = (typeof STATES)[number];

const TRANSITIONS: Record<State, readonly State[]> = {
  proposed: ["todo", "cancelled"],
  todo: ["queued", "cancelled"],
  queued: ["in_progress", "cancelled"],
  in_progress: ["blocked", "review", "cancelled"],
  blocked: ["in_progress", "cancelled"],
  review: ["in_progress", "done", "cancelled"],
  done: [],
  cancelled: [],
};

/** Fields that must be present before a proposed card can become a real ticket. */
export interface SpecFields {
  goal: string;
  out_of_scope: string;
  acceptance: string;
  likely_files: readonly string[];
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
  if (to === "in_progress" && from !== "queued" && from !== "blocked" && from !== "review") {
    return "only a queued ticket can start";
  }
  if (from === "done" || from === "cancelled") return `${from} is final`;
  return `cannot go from ${from} to ${to}`;
}
