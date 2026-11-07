import type { AgentRunRecord, PlannerTurn } from "./db/db.js";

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
  /** Model calls per turn, averaged over the turns that recorded a count. */
  avgTurns: number;
  /** Tool calls per model call: the batching ratio. Above one means batching. */
  callsPerRound: number;
  /** How often a turn sent the `explore` scout, averaged the same way. */
  avgExplored: number;
  /** Turns written before the round count existed; not zeros, not counted. */
  uncounted: number;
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

/** One decimal: a scout every other turn is 0.5, not 1. */
const mean1 = (values: number[]): number =>
  values.length === 0
    ? 0
    : Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;

export function summariseTurns(turns: PlannerTurn[]): TurnSummary {
  const firsts = turns
    .map((turn) => turn.first_event_ms)
    .filter((value): value is number => value !== null);
  // A turn with no round count predates the counter; averaging it as zero
  // would quietly make every old turn look perfectly batched.
  const counted = turns.filter((turn) => turn.turns > 0);
  const rounds = counted.reduce((sum, turn) => sum + turn.turns, 0);
  const calls = counted.reduce((sum, turn) => sum + turn.tool_calls, 0);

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
    avgTurns: mean(counted.map((turn) => turn.turns)),
    callsPerRound: rounds === 0 ? 0 : Math.round((calls / rounds) * 10) / 10,
    avgExplored: mean1(counted.map((turn) => turn.explored)),
    uncounted: turns.length - counted.length,
    capped: turns.filter((turn) => turn.capped !== null).length,
    avgIndexMs: mean(turns.map((turn) => turn.index_ms)),
  };
}

/**
 * What a set of ticket runs cost, in aggregate.
 *
 * The same shape as the planner's summary, because it answers the same
 * question: how long did a run take, and what did it spend that time on. Turns
 * and calls come from the run's own counters — the trace on the card is capped
 * at twelve rows and would understate every long run.
 */
export interface RunSummary {
  count: number;
  completed: number;
  stalled: number;
  failed: number;
  p50Ms: number;
  p90Ms: number;
  avgTurns: number;
  avgToolCalls: number;
  avgFailedCalls: number;
  /** Runs written before the counters existed. Their averages are not zeros. */
  uncounted: number;
}

export function summariseRuns(runs: AgentRunRecord[]): RunSummary {
  const known = runs.filter((run) => run.tool_calls !== null);
  const durations = runs
    .map((run) => (run.ended_at ? Date.parse(run.ended_at) - Date.parse(run.started_at) : null))
    .filter((value): value is number => value !== null && Number.isFinite(value) && value >= 0);

  return {
    count: runs.length,
    completed: runs.filter((run) => run.state === "completed").length,
    stalled: runs.filter((run) => run.state === "stalled").length,
    failed: runs.filter((run) => run.state === "failed").length,
    p50Ms: percentile(durations, 0.5),
    p90Ms: percentile(durations, 0.9),
    avgTurns: mean(known.map((run) => run.turns ?? 0)),
    avgToolCalls: mean(known.map((run) => run.tool_calls ?? 0)),
    avgFailedCalls: mean(known.map((run) => run.failed_calls ?? 0)),
    uncounted: runs.length - known.length,
  };
}
