import { parseThinkingLevel, type ThinkingLevel } from "./thinking.js";

/**
 * Board-scoped knobs a person can change while the board is running.
 *
 * They live in the database, not in the browser: concurrency is the allocator's
 * limit for every tab and phone, planner thinking is read before a turn starts,
 * tests-first and the planner's agent choice are read when a ticket run starts.
 * A reload must not change them.
 */

export const DEFAULT_MAX_AGENTS = 2;
/** Two is the floor a solo machine can always sustain; six is the UI ceiling. */
export const MIN_MAX_AGENTS = 2;
export const MAX_MAX_AGENTS = 6;

export const DEFAULT_PLANNER_THINKING: ThinkingLevel = "high";
export const DEFAULT_TESTS_FIRST_ENABLED = false;
export const DEFAULT_PLANNER_CHOICE_ENABLED = true;

export interface BoardSettings {
  /** Ticket runs the allocator may have in flight at once, board-wide. */
  maxAgents: number;
  /** The planner's thinking level for the next turn. */
  plannerThinking: ThinkingLevel;
  /** Write and review verified tickets' tests before implementation. */
  testsFirstEnabled: boolean;
  /**
   * New developer runs use the model the planner chose for their ticket. Off,
   * every run uses the developer agent's own model.
   */
  plannerChoiceEnabled: boolean;
  /** Last planner harness/model picked in New Task, remembered per board. */
  plannerHarness?: string;
  plannerModel?: string;
  hiddenModels?: Record<string, string[]>;
  /** Runtime-only signal that an environment or app option forces this off. */
  testsFirstForcedOff?: boolean;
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
