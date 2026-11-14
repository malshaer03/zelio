import { useEffect, useRef, useState } from "react";
import {
  Brain,
  ChevronDown,
  CircleX,
  Eye,
  FileText,
  Folder,
  Globe,
  ListChecks,
  Loader2,
  Pencil,
  Search,
  Terminal,
  TimerOff,
  Wrench,
} from "lucide-react";

import type { TurnStatus } from "../../orchestrator/types.js";
import { failedTests } from "../../run/actions.js";
import type { AgentAction } from "../../run/types.js";
import { cn, formatElapsed } from "../lib/utils.js";

/**
 * One vocabulary for every agent the person watches.
 *
 * The planner in the panel and the planner behind the new-task wizard are the
 * same process reporting the same events, so they render the same way: a label
 * built from the tool that is actually running, the elapsed time, and the trace
 * of calls folded open underneath. A worker on a ticket renders that same trace,
 * because "what did it do, and what broke" is one question whoever is asking.
 */

/** How long one label stays on screen, however fast the next event arrives. */
const MIN_DWELL_MS = 600;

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
  // The same text a finished run keeps, so the line does not change shape the
  // moment the run stops.
  const elapsed = formatElapsed(now - (status?.startedAt ?? mountedAt));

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
      <span className="shrink-0 tabular-nums">· {elapsed}</span>
    </p>
  );
}

/**
 * The actions a turn or a run has taken, newest last. The fold is the product:
 * the summary names the latest call, and opening it turns the same lines into a
 * scrollable trace where a failed call carries the output that explains it.
 *
 * Not the model's reasoning — the harness reports prose and tool events, not a
 * thinking stream — but the tools that ran, which is the part a person can act
 * on: "it read four files and never ran a test".
 */
export function ActionList({ actions }: { actions?: AgentAction[] }) {
  // Open by default, and still collapsible: a trace nobody can see is a tail
  // with extra steps. State rather than the `open` attribute, so a status event
  // arriving every second does not reopen a fold the person just closed.
  const [open, setOpen] = useState(true);
  const list = useRef<HTMLOListElement>(null);
  // Following is a person's intent, not a mode: it starts on, survives every
  // row the run appends, and ends the moment they scroll up to read something.
  const following = useRef(true);
  const count = actions?.length ?? 0;

  // A live trace is read at its tail. Each new row lands at the bottom, so the
  // newest call stays in view without the person chasing it — but only while
  // they are at the bottom: a trace they scrolled up to read stays put.
  //
  // The dependency is the array, not its length: the trace keeps the last
  // `MAX_ACTIONS` rows, so once the cap is reached the count never changes
  // again while the rows underneath it do. Depending on the length stopped
  // following exactly when a long run needed it most.
  useEffect(() => {
    const trace = list.current;
    // A closed fold is not on screen, and a trace too short to overflow has
    // nowhere to scroll: neither should move the page or record a position.
    if (!trace || !open) return;
    if (trace.scrollHeight <= trace.clientHeight) return;
    if (!following.current) return;
    trace.scrollTop = trace.scrollHeight;
  }, [actions, open]);

  if (!actions || count === 0) return null;

  const latest = actions.at(-1)!;

  return (
    <details
      className="group mt-1 pl-5"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      data-actions=""
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[11.5px] text-ink-faint select-none hover:text-ink-soft">
        <ChevronDown className="size-3 shrink-0 transition-transform group-open:rotate-180" />
        <span className="min-w-0 truncate">
          {`${count} action${count === 1 ? "" : "s"} · ${latest.detail || latest.label}`}
        </span>
      </summary>
      <ol
        ref={list}
        className="mt-1 max-h-56 space-y-0.5 overflow-y-auto border-l border-line pl-2"
        onScroll={(event) => {
          const trace = event.currentTarget;
          // Landing on the bottom row — by hand, or by the effect above — is
          // what turns following back on; anywhere else turns it off.
          following.current = trace.scrollHeight - trace.scrollTop - trace.clientHeight <= 1;
        }}
      >
        {actions.map((action) => (
          <ActionRow key={action.id} action={action} />
        ))}
      </ol>
    </details>
  );
}

function ActionRow({ action }: { action: AgentAction }) {
  const detail = action.detail || action.label;
  // An empty result is not evidence: output that is only whitespace folds the
  // same way output that was never there does.
  const output = action.output?.trim() ? action.output : undefined;
  // Marking is evidence, not prose: a test name is read only out of the output
  // a failed call kept, so a done row that merely mentions FAIL stays a row.
  const failures = action.state === "failed" ? failedTests(output) : [];

  const state =
    action.state === "running"
      ? "Running"
      : action.state === "failed"
        ? "Failed"
        : action.state === "timed_out"
          ? "Timed out"
          : action.state === "cancelled"
            ? "Cancelled"
            : action.endedAt
              ? `${Math.max(1, Math.round((action.endedAt - action.startedAt) / 1000))}s`
              : null;

  const row = (
    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] leading-snug">
      <ActionIcon action={action} />
      <span className="shrink-0 text-ink-soft">{action.name}</span>
      <span className="shrink-0 text-ink-faint">·</span>
      <span
        className={cn("truncate text-ink-faint", action.state === "running" && "shimmer-text")}
        title={action.label}
      >
        {detail}
      </span>
      {state && (
        <span
          className={cn(
            "ml-auto shrink-0 text-[10.5px] tabular-nums",
            action.state === "failed"
              ? "text-danger-ink"
              : action.state === "timed_out"
                ? "text-warning-ink"
                : "text-ink-faint",
          )}
        >
          {state}
        </span>
      )}
      {output && failures.length === 0 && (
        <ChevronDown className="size-3 shrink-0 text-ink-faint transition-transform group-open/row:rotate-180" />
      )}
    </span>
  );

  // A failed test run names its broken tests on the row, each one a fold over
  // its own excerpt. The log itself stays folded away: the names are the answer
  // and the excerpt is the evidence, so printing the tail in between adds noise.
  if (failures.length > 0) {
    return (
      <li className="min-w-0 py-0.5" data-action-state={action.state} data-test-failed="">
        {row}
        <ol className="mt-0.5 mb-1 ml-5 space-y-0.5 border-l border-line pl-2">
          {failures.map((failure) => (
            <li key={failure.name} className="min-w-0">
              <details className="group/test">
                <summary className="cursor-pointer list-none truncate font-mono text-[10.5px] leading-snug text-danger-ink hover:text-danger-ink">
                  {failure.name}
                </summary>
                <pre className="mt-0.5 mb-0.5 max-h-40 overflow-auto rounded border border-line bg-canvas px-2 py-1.5 font-mono text-[10.5px] leading-snug whitespace-pre-wrap text-ink-soft">
                  {failure.excerpt}
                </pre>
              </details>
            </li>
          ))}
        </ol>
      </li>
    );
  }

  if (!output) {
    return (
      <li className="min-w-0 py-0.5" data-action-state={action.state}>
        {row}
      </li>
    );
  }

  return (
    <li className="min-w-0" data-action-state={action.state}>
      <details className="group/row">
        <summary className="cursor-pointer list-none py-0.5">{row}</summary>
        <pre className="mt-1 mb-1 ml-5 max-h-40 overflow-auto rounded border border-line bg-canvas px-2 py-1.5 font-mono text-[10.5px] leading-snug whitespace-pre-wrap text-ink-soft">
          {output}
        </pre>
      </details>
    </li>
  );
}

/**
 * One icon per tool, from the tool's name. Failure and a timeout win over the
 * tool, because those are the states a person scans for, and they look
 * different because they need different fixes. An unknown
 * tool gets a wrench rather than a guessed picture: the label is the fact, the
 * icon is decoration.
 */
export function ActionIcon({ action }: { action: AgentAction }) {
  const className = "size-3.5 shrink-0";
  if (action.state === "running") return <Loader2 className={cn(className, "animate-spin")} />;
  if (action.state === "failed") return <CircleX className={cn(className, "text-danger-ink")} />;
  if (action.state === "timed_out")
    return <TimerOff className={cn(className, "text-warning-ink")} />;
  return <ToolIcon tool={action.tool} />;
}

export function ToolIcon({ tool }: { tool: string | null }) {
  const className = "size-3.5 shrink-0";
  switch (tool) {
    case "index":
      return <Folder className={className} />;
    case "check":
      return <ListChecks className={className} />;
    case null:
      return <Brain className={className} />;
    case "bash":
      return <Terminal className={className} />;
    case "read":
      return <FileText className={className} />;
    case "grep":
    case "find":
      return <Search className={className} />;
    case "ls":
      return <Folder className={className} />;
    case "edit":
    case "write":
      return <Pencil className={className} />;
    case "web_search":
    case "web_fetch":
      return <Globe className={className} />;
    case "watchdog":
      return <Eye className={className} />;
    default:
      return <Wrench className={className} />;
  }
}

/** The line's icon: the tool in flight, or a spinner where the name is unknown. */
function StatusIcon({ tool }: { tool: string | null }) {
  if (tool === null) return <Brain className="size-3.5 shrink-0" />;
  return <ToolIcon tool={tool} />;
}
