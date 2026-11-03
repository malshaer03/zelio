import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, Square, TriangleAlert } from "lucide-react";

import type { RunStatus } from "../lib/api";
import { cn } from "../lib/utils";
import { TurnLine, TurnSteps, useTurnSteps } from "./turn-line";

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
  const seconds = Math.max(0, Math.round((endedAt - run.startedAt) / 1000));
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
          ? "text-red-700"
          : run.phase === "stalled"
            ? "text-amber-700"
            : run.phase === "done"
              ? "text-emerald-700"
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
          data-run-tokens={run.tokens.input + run.tokens.output}
          title={`${run.tokens.input.toLocaleString()} in · ${run.tokens.output.toLocaleString()} out`}
        >
          · {compactTokens(run.tokens.input + run.tokens.output)} tok
        </span>
      )}
      <span className="shrink-0 tabular-nums text-ink-faint">· {seconds}s</span>
    </p>
  );
}

/** A card is narrow; thousands are enough to see the size, not the exact bill. */
function compactTokens(value: number): string {
  if (value < 1_000) return String(value);
  const thousands = value / 1_000;
  return `${thousands < 10 ? thousands.toFixed(1).replace(/\.0$/, "") : Math.round(thousands)}k`;
}

/**
 * The trace a ticket's run leaves, in the same voice as the planner. While it
 * is live the line is the wizard's line: what the tool is doing, how long, and
 * the steps so far folded underneath. When it ends, the line keeps the run's
 * phase so a failure is not dressed up as work still in flight.
 *
 * This replaces the terminal tail on the ticket. Raw output was unbounded and
 * had no semantics; a tool label and an error are the two facts a person can
 * act on. The key on this component belongs to the run id, so a new attempt
 * starts a new trace instead of inheriting the previous one.
 */
export function RunTrace({ run }: { run?: RunStatus }) {
  const steps = useTurnSteps(run ?? null);

  if (!run) {
    return (
      <p className="text-[12.5px] leading-relaxed text-ink-faint" data-run-trace="">
        No active run.
      </p>
    );
  }

  const live = run.phase === "running";

  return (
    <div className="space-y-1" data-run-trace="">
      {live ? <TurnLine status={run} /> : <RunActivity run={run} />}
      <TurnSteps steps={steps} />
      {!live && run.error && (
        <p className="pl-5 text-[11.5px] leading-snug text-red-700" data-run-error="">
          {run.error}
        </p>
      )}
    </div>
  );
}
