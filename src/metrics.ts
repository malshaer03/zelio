import type { PlannerTurn } from "./db/db.js";

/**
 * What a set of planner turns cost, in aggregate.
 *
 * Percentiles rather than means for time: one 3-minute turn that hit a cold map
 * should not move the number that describes a normal turn. The average is kept
 * only where the spread does not matter — how many tools a turn used.
 */
export interface TurnSummary {
  count: number;
  /** Turns that never produced a plan: a harness failure or a timeout. */
  failed: number;
  p50Ms: number;
  p90Ms: number;
  /** Spawn → first record. Null when no turn in the set ever spoke. */
  p50FirstEventMs: number | null;
  avgToolCalls: number;
  /**
   * Turns that hit their tool budget — steered to write the block, or stopped
   * for not doing it. A budget no turn ever reaches is a budget that is doing
   * nothing; this is the number that says whether the ceiling is real.
   */
  capped: number;
  /** Time spent waiting on the repo map: the board's cost, not the model's. */
  avgIndexMs: number;
}

/** Nearest-rank percentile. Small sets are the normal case here. */
export function percentile(values: number[], rank: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].toSorted((a, b) => a - b);
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil(rank * sorted.length) - 1));
  return sorted[at] ?? 0;
}

const mean = (values: number[]): number =>
  values.length === 0
    ? 0
    : Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);

export function newTaskTurns(turns: PlannerTurn[]): PlannerTurn[] {
  return turns.filter(
    (turn) => turn.kind === "task" && ["intake", "research", "new-task"].includes(turn.mode ?? ""),
  );
}

export function summariseTurns(turns: PlannerTurn[]): TurnSummary {
  const firsts = turns
    .map((turn) => turn.first_event_ms)
    .filter((value): value is number => value !== null);

  return {
    count: turns.length,
    failed: turns.filter((turn) => !turn.ok).length,
    p50Ms: percentile(
      turns.map((turn) => turn.duration_ms),
      0.5,
    ),
    p90Ms: percentile(
      turns.map((turn) => turn.duration_ms),
      0.9,
    ),
    p50FirstEventMs: firsts.length === 0 ? null : percentile(firsts, 0.5),
    avgToolCalls: mean(turns.map((turn) => turn.tool_calls)),
    capped: turns.filter((turn) => turn.capped !== null).length,
    avgIndexMs: mean(turns.map((turn) => turn.index_ms)),
  };
}
