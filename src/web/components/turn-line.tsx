import { useEffect, useRef, useState } from "react";
import { Brain, FileText, Folder, Globe, Loader2, Search } from "lucide-react";

import type { TurnStatus } from "../../orchestrator/types.js";

/**
 * One vocabulary for every agent the person watches.
 *
 * The planner in the panel and the planner behind the new-task wizard are the
 * same process reporting the same events, so they render the same way: a label
 * built from the tool that is actually running, the elapsed time, and — where
 * there is room for it — the steps so far. Two shimmering lines with two
 * different ideas of "thinking" is how a product starts disagreeing with itself.
 */

/** How long one label stays on screen, however fast the next event arrives. */
const MIN_DWELL_MS = 600;

/** How many steps the collapsed trace keeps before it starts dropping the oldest. */
const MAX_STEPS = 8;

/**
 * A clock these lines can trust. "12s" is a claim about time, and a component
 * that renders once makes it false the moment after.
 */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * Add a label to a trace, as a list rather than a side effect so the rule can be
 * read: consecutive duplicates collapse (six reads of the same file are one
 * step), and the trace is bounded, because a turn that ran for ten minutes
 * should not become ten minutes of text.
 */
export function addStep(steps: string[], label: string, limit = MAX_STEPS): string[] {
  if (!label || steps.at(-1) === label) return steps;
  return [...steps, label].slice(-limit);
}

/** The labels one turn has shown, newest last. Empty between turns. */
export function useTurnSteps(status: TurnStatus | null, limit = MAX_STEPS): string[] {
  const [steps, setSteps] = useState<string[]>([]);

  useEffect(() => {
    if (!status) {
      setSteps((current) => (current.length === 0 ? current : []));
      return;
    }
    setSteps((current) => addStep(current, status.label ?? "", limit));
  }, [status, limit]);

  return steps;
}

/**
 * The current step: what the harness says it is doing, how long the turn has
 * been running, and an icon for the tool. Nothing here is inferred from a phase
 * name — a label is a tool that actually started, and the gap between them is
 * honestly called thinking.
 */
export function TurnLine({ status, indexing }: { status: TurnStatus | null; indexing?: boolean }) {
  const [mountedAt] = useState(() => Date.now());
  const now = useNow(1000);
  // The server stamps the turn, so a window that joins one late still counts
  // from the turn's start instead of restarting the clock at 0.
  const seconds = Math.max(0, Math.round((now - (status?.startedAt ?? mountedAt)) / 1000));

  // Indexing is the one phase the server can prove, because it owns the flag.
  // Everything else is a tool event or the honest gap between them.
  const wanted = indexing ? "Indexing the repo" : (status?.label ?? "Thinking");

  // Six fast reads would otherwise flash six labels in two seconds, which reads
  // as chaos rather than progress. Each label is held long enough to be read.
  const [shown, setShown] = useState(wanted);
  const changedAt = useRef(Date.now());
  useEffect(() => {
    if (wanted === shown) return;
    const wait = Math.max(0, MIN_DWELL_MS - (Date.now() - changedAt.current));
    const timer = window.setTimeout(() => {
      setShown(wanted);
      changedAt.current = Date.now();
    }, wait);
    return () => window.clearTimeout(timer);
  }, [wanted, shown]);

  return (
    <p className="flex items-center gap-2 text-[12.5px] text-ink-faint" aria-live="polite">
      <StatusIcon tool={indexing ? "index" : (status?.tool ?? null)} />
      <span className="shimmer-text truncate">{shown}</span>
      <span className="shrink-0 tabular-nums">· {seconds}s</span>
    </p>
  );
}

/**
 * What the turn has done so far, folded away. This is not the model's reasoning
 * — the harness does not report it — it is the sequence of tools that ran, which
 * is the part a person can act on: "it has read four files and not run a test".
 */
export function TurnSteps({ steps }: { steps: string[] }) {
  // One step is what the line above already says; the list is only worth a click
  // once it can tell the person something the line cannot.
  if (steps.length < 2) return null;

  return (
    <details className="group mt-1 pl-5">
      <summary className="cursor-pointer list-none text-[11.5px] text-ink-faint select-none hover:text-ink-soft">
        <span className="group-open:hidden">{`${steps.length} steps so far`}</span>
        <span className="hidden group-open:inline">Hide steps</span>
      </summary>
      <ol className="mt-1 space-y-0.5 border-l border-line pl-2">
        {steps.map((step, index) => (
          <li key={`${index}-${step}`} className="truncate text-[11px] text-ink-faint" title={step}>
            {step}
          </li>
        ))}
      </ol>
    </details>
  );
}

/**
 * One icon per tool, from the tool's name. An unknown tool gets the loader glyph
 * rather than a guessed picture: the label is the fact, the icon is decoration.
 */
function StatusIcon({ tool }: { tool: string | null }) {
  const className = "size-3.5 shrink-0";
  switch (tool) {
    case "index":
      return <Folder className={className} />;
    case null:
      return <Brain className={className} />;
    case "read":
      return <FileText className={className} />;
    case "grep":
    case "find":
      return <Search className={className} />;
    case "ls":
      return <Folder className={className} />;
    case "web_search":
    case "web_fetch":
      return <Globe className={className} />;
    default:
      return <Loader2 className={className} />;
  }
}
