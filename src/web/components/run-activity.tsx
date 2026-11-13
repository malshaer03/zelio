import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, Square, TriangleAlert } from "lucide-react";

import type { RunStatus } from "../lib/api";
import { cn, formatElapsed, formatRunCost, formatRunSpend } from "../lib/utils";
import { ActionIcon, TurnLine } from "./turn-line";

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
export function RunActivity({ run, showCost = true }: { run: RunStatus; showCost?: boolean }) {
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
      {showCost && run.tokens && (
        <span
          className="shrink-0 tabular-nums text-ink-faint"
          data-run-cost={run.tokens.cost ?? "none"}
          title={
            typeof run.tokens.cost === "number"
              ? `This run's own spend: ${formatRunCost(run.tokens.cost)}`
              : "The harness reported no cost for this run"
          }
        >
          · {formatRunSpend(run.tokens.cost, run.tokens.input, run.tokens.output)}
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
 * This replaces the terminal tail on the ticket. Raw output was unbounded and
 * had no semantics; a tool label and an error are the two facts a person can
 * act on. The key on this component belongs to the run id, so a new attempt
 * starts a new trace instead of inheriting the previous one.
 */
export function RunTrace({ run }: { run?: RunStatus }) {
  if (!run) {
    return (
      <p className="text-[12.5px] leading-relaxed text-ink-faint" data-run-trace="">
        No active run.
      </p>
    );
  }

  const live = run.phase === "running";

  return (
    <details className="rounded-lg border border-line px-3 py-2" data-run-trace="">
      <summary className="cursor-pointer list-none">
        <span className="mr-1 text-[10.5px] font-semibold uppercase text-ink-faint">
          {run.profile ?? "Agent"}
        </span>
        {live ? <TurnLine status={run} /> : <RunActivity run={run} />}
      </summary>
      <div className="mt-2 space-y-1 border-t border-line pt-2">
        <ul className="space-y-1" aria-label="Observed actions">
          {(run.actions ?? []).map((action) => (
            <li key={action.id} className="flex items-center gap-1.5 text-[11.5px] text-ink-soft">
              <ActionIcon action={action} />
              {action.label} · {action.state}
            </li>
          ))}
        </ul>
        {!live && run.error && (
          <p className="pl-5 text-[11.5px] leading-snug text-danger-ink" data-run-error="">
            {run.error}
          </p>
        )}
      </div>
    </details>
  );
}
