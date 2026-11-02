import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, Square, TriangleAlert } from "lucide-react";

import type { RunStatus } from "../lib/api";
import { cn } from "../lib/utils";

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
  const seconds = Math.max(0, Math.round((now - run.startedAt) / 1000));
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
      <span className="shrink-0 tabular-nums text-ink-faint">· {seconds}s</span>
    </p>
  );
}
