import { parseThinkingLevel, type ThinkingLevel } from "./thinking.js";

/**
 * Board-scoped knobs a person can change while the board is running.
 *
 * They live in the database, not in the browser: concurrency is the allocator's
 * limit for every tab and phone, and the planner's thinking is read by the
 * server before a turn starts. A reload must not change either.
 */

export const DEFAULT_MAX_AGENTS = 2;
/** Two is the floor a solo machine can always sustain; six is the UI ceiling. */
export const MIN_MAX_AGENTS = 2;
export const MAX_MAX_AGENTS = 6;

export const DEFAULT_PLANNER_THINKING: ThinkingLevel = "high";

export interface BoardSettings {
  /** Ticket runs the allocator may have in flight at once, board-wide. */
  maxAgents: number;
  /** The planner's thinking level for the next turn. */
  plannerThinking: ThinkingLevel;
  /** Auto lets each ticket use its validated planner choice; fixed overrides it. */
  developerModelMode: "auto" | "fixed";
  /** Fixed developer model ID, within the configured developer harness. */
  developerModel: string;
}

export function asMaxAgents(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number)) return null;
  if (number < MIN_MAX_AGENTS || number > MAX_MAX_AGENTS) return null;
  return number;
}

export function asPlannerThinking(value: unknown): ThinkingLevel | null {
  return typeof value === "string" ? (parseThinkingLevel(value) ?? null) : null;
}
