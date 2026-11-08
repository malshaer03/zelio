import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, Square, TriangleAlert } from "lucide-react";

import type { RunStatus } from "../lib/api";
import { cn, formatElapsed, formatRunCost } from "../lib/utils";
import { ActionList, TurnLine } from "./turn-line";

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * One line of live activity on a running card. It comes from the process, not
 * from the ticket state: a finished run does not move the card by itself.
 */
export function RunActivity({ run }: { run: RunStatus }) {
  const live = run.phase === "running";
  const now = useNow(live ? 1000 : 15_000);
  // A finished run is a fact, not a clock. The server stamps `endedAt`, so
  // remounting this line tomorrow still shows the same duration.
  const endedAt = run.endedAt ?? (live ? now : run.startedAt);
  // The same text the live line renders: a run does not change format when it
  // stops, only stops moving.
  const elapsed = formatElapsed(endedAt - run.startedAt);
  const Icon = live
    ? Loader2
    : run.phase === "failed"
      ? AlertCircle
      : run.phase === "cancelled"
        ? Square
        : run.phase === "stalled"
          ? TriangleAlert
          : CheckCircle2;

  return (
    <p
      className={cn(
        "flex items-center gap-1.5 text-[11.5px] leading-snug",
        run.phase === "failed"
          ? "text-danger-ink"
          : run.phase === "stalled"
            ? "text-warning-ink"
            : run.phase === "done"
              ? "text-success-ink"
              : "text-ink-soft",
      )}
      title={run.error ?? run.label}
      data-run-phase={run.phase}
    >
      <Icon className={cn("size-3.5 shrink-0", live && "animate-spin")} />
      <span className={cn("truncate", live && "shimmer-text")}>{run.label}</span>
      {run.attempts !== undefined && run.attempts > 1 && (
        <span
          className="shrink-0 text-ink-faint tabular-nums"
          title="Attempts are counted, not hidden: a ticket that needs two runs is telling you something"
        >
          · {run.attempt ?? 1} of {run.attempts}
        </span>
      )}
      {run.tokens && (
        <span
          className="shrink-0 tabular-nums text-ink-faint"
          data-run-cost={run.tokens.cost ?? "none"}
          title={
            typeof run.tokens.cost === "number"
              ? `This run's own spend: ${formatRunCost(run.tokens.cost)}`
              : "The harness reported no cost for this run"
          }
        >
          · {formatRunCost(run.tokens.cost)}
        </span>
      )}
      <span className="shrink-0 tabular-nums text-ink-faint">· {elapsed}</span>
    </p>
  );
}

/**
 * The trace a ticket's run leaves, in the same voice as the planner. While it
 * is live the line is the wizard's line: what the tool is doing, how long, and
 * the action trace folded open underneath. When it ends, the line keeps the run's
 * phase so a failure is not dressed up as work still in flight.
 *
 * A ticket can be run more than once — a developer and then a reviewer, or a
 * retry — so every run gets its own block, headed by the agent that produced
 * it. The key on a block is its run id: a live update replaces that block and
 * leaves the finished ones above it untouched.
 */
export function RunTrace({
  run,
  runs,
  history: historyProp,
}: {
  /** One run, for callers that do not have the ticket's history. */
  run?: RunStatus;
  /** The ticket's runs, oldest first. An empty list is "no run here". */
  runs?: RunStatus[];
  /** Alias for `runs`, for callers that name the whole history. */
  history?: RunStatus[];
}) {
  const history = runs ?? historyProp ?? (run ? [run] : []);
  if (history.length === 0) {
    return (
      <p className="text-[12.5px] leading-relaxed text-ink-faint" data-run-trace="">
        No active run.
      </p>
    );
  }

  return (
    <div className="space-y-3" data-run-trace="">
      {history.map((entry, index) => {
        const agent = entry.profile?.trim() || "Agent";
        return (
          <section
            key={entry.runId || `run-${index}`}
            className="space-y-1 border-t border-line pt-2 first:border-t-0 first:pt-0"
            data-run-block=""
            data-run-agent={agent}
          >
            <div className="flex items-baseline gap-1.5">
              <span className="text-[11px] font-semibold text-ink" data-run-agent-name="">
                {agent}
              </span>
              <span className="ml-auto text-[10.5px] text-ink-faint">{entry.phase}</span>
            </div>
            <RunTraceEntry run={entry} />
          </section>
        );
      })}
    </div>
  );
}

function RunTraceEntry({ run }: { run: RunStatus }) {
  const live = run.phase === "running";

  return (
    <div className="space-y-1">
      {live ? <TurnLine status={run} /> : <RunActivity run={run} />}
      <ActionList actions={run.actions} />
      {!live && run.error && (
        <p className="pl-5 text-[11.5px] leading-snug text-danger-ink" data-run-error="">
          {run.error}
        </p>
      )}
    </div>
  );
}

/** The history-shaped name for the same component. */
export const RunHistory = RunTrace;
