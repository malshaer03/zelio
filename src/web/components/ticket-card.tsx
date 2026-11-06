import { useEffect, useState, type ReactNode } from "react";
import { CalendarDays, CircleUserRound, Coins, Eye, Flag, Tag, Timer } from "lucide-react";

import {
  checkSpecGaps,
  type AgentRunRecord,
  type Comment,
  type RunStatus,
  type State,
  type Ticket,
} from "../lib/api";
import { cn, formatRunCost } from "../lib/utils";
import { RunActivity } from "./run-activity";
import { Card } from "./ui/card";

function MetaChip({
  title,
  chip,
  tone,
  children,
}: {
  title: string;
  /** Which fact this chip carries, so a test can find it without the icon. */
  chip?: string;
  tone?: "danger" | "accent";
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      data-chip={chip}
      className={cn(
        "grid size-8 place-items-center rounded-lg border border-line bg-surface text-ink-faint",
        tone === "danger" && "border-danger-line text-danger-ink",
        tone === "accent" && "accent-text",
      )}
    >
      {children}
    </span>
  );
}

function createdLabel(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "an unknown date";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * A run's length the way a person reads it aloud: two units at most, because
 * "1h 24m 9s" is a stopwatch, not a sentence.
 */
export function formatRunDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${total % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** `12.3k in · 410 out` — the same reading as the panel, one line shorter. */
export function formatRunTokens(input: number | null, output: number | null): string {
  if (input === null && output === null) return "Tokens not reported";
  return `${formatTokenCount(input ?? 0)} in · ${formatTokenCount(output ?? 0)} out`;
}

function formatTokenCount(value: number): string {
  if (value < 1000) return String(Math.round(value));
  const thousands = value / 1000;
  if (thousands < 999.95) return `${trimTrailingZero(thousands.toFixed(1))}k`;
  return `${trimTrailingZero((value / 1_000_000).toFixed(1))}m`;
}

function trimTrailingZero(text: string): string {
  return text.endsWith(".0") ? text.slice(0, -2) : text;
}

/**
 * A live run's clock. Only a running run needs a tick: a finished one has a
 * stamped end, and re-rendering it every second would only burn frames.
 */
function useRunClock(live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  return now;
}

interface RunFacts {
  /** What the timer chip says on hover. */
  duration: string;
  /** What the cost chip says: the ticket's whole spend, in dollars. */
  cost: string;
  /** The latest run's token columns, kept for any reader that still wants them. */
  tokens: string;
}

/**
 * The two facts a card can state without being opened. A live run is read from
 * the process (its start is known, its end is not); everything else comes from
 * the latest stored row, so a finished run keeps its numbers after a reload.
 *
 * A missing number is never shown as zero: no run is "No run yet", a run the
 * harness reported no usage for is "Tokens not reported", a run the harness
 * priced nothing for is "Cost not reported", and a stored run with no end is
 * "duration unknown".
 *
 * `totalCost` is the ticket's spend summed over every run it has. The card is
 * about the ticket, so that is what its cost chip says; the stored row answers
 * only when the board has not sent a total yet.
 */
export function runFacts(
  run: RunStatus | undefined,
  record: AgentRunRecord | undefined,
  now = Date.now(),
  totalCost: number | null = null,
): RunFacts {
  const live = run?.phase === "running";
  // A record from an earlier attempt must not answer for the attempt in flight.
  const stored = record && (!live || run?.runId === record.id) ? record : null;

  const started = stored ? Date.parse(stored.started_at) : Number.NaN;
  const ended = stored?.ended_at ? Date.parse(stored.ended_at) : Number.NaN;

  let duration: string;
  if (live) {
    duration = formatRunDuration(now - run.startedAt);
  } else if (Number.isFinite(started) && Number.isFinite(ended)) {
    duration = formatRunDuration(ended - started);
  } else if (run?.endedAt !== undefined) {
    // The process has stopped but the stored row is still the one read before
    // it did. The status is newer, so it answers until the row catches up.
    duration = formatRunDuration(run.endedAt - run.startedAt);
  } else if (stored) {
    duration = "duration unknown";
  } else {
    duration = "No run yet";
  }

  let tokens: string;
  if (stored && (stored.input_tokens !== null || stored.output_tokens !== null)) {
    tokens = formatRunTokens(stored.input_tokens, stored.output_tokens);
  } else if (live) {
    tokens = "Tokens not reported yet";
  } else if (stored || run) {
    tokens = "Tokens not reported";
  } else {
    tokens = "No run yet";
  }

  let cost: string;
  const reported = totalCost ?? (live ? run.tokens?.cost : stored?.cost);
  if (typeof reported === "number") {
    cost = formatRunCost(reported);
  } else if (live) {
    cost = "Cost not reported yet";
  } else if (stored || run) {
    cost = "Cost not reported";
  } else {
    cost = "No run yet";
  }

  return { duration, tokens, cost };
}

export function TicketCard({
  ticket,
  run,
  runRecord,
  runCost,
  comments = [],
  onOpen,
  onMove,
}: {
  ticket: Ticket;
  run?: RunStatus;
  /** The ticket's latest stored run, read board-wide, so the chips need no click. */
  runRecord?: AgentRunRecord | null;
  /** The ticket's spend summed over every run it has, read board-wide. */
  runCost?: number | null;
  comments?: Comment[];
  onOpen?: () => void;
  onMove?: (to: State) => void;
}) {
  const isDraft = ticket.state === "proposed";
  const gaps = isDraft ? checkSpecGaps(ticket) : [];
  const blocked = ticket.state === "blocked" && Boolean(ticket.blocker_reason);
  const live = run?.phase === "running";
  const now = useRunClock(Boolean(live));
  const facts = runFacts(run, runRecord ?? undefined, now, runCost ?? null);

  return (
    <Card
      className={cn(
        "group cursor-pointer p-4 transition-shadow",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
        isDraft && "card-draft",
        !isDraft && "hover:card-surface-hover",
      )}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onOpen?.();
      }}
      aria-label={`Open ${ticket.id} timeline`}
    >
      <h3 className="text-[16.5px] leading-snug font-semibold tracking-[-0.01em] break-words text-ink">
        {ticket.title}
      </h3>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <MetaChip title={ticket.profile ?? "Unassigned"} chip="assignee">
          <CircleUserRound className="size-[18px]" strokeWidth={1.8} />
        </MetaChip>
        <MetaChip title={facts.duration} chip="timer">
          <Timer className="size-[18px]" strokeWidth={1.8} />
        </MetaChip>
        <MetaChip title={facts.cost} chip="cost">
          <Coins className="size-[18px]" strokeWidth={1.8} />
        </MetaChip>
        <MetaChip title={`Created ${createdLabel(ticket.created_at)}`} chip="created">
          <CalendarDays className="size-[18px]" strokeWidth={1.8} />
        </MetaChip>
        <MetaChip
          title={blocked ? `Blocked: ${ticket.blocker_reason}` : "No blocker"}
          chip="blocker"
          tone={blocked ? "danger" : undefined}
        >
          <Flag className="size-[18px]" strokeWidth={1.8} />
        </MetaChip>
        <MetaChip
          chip="files"
          title={`${ticket.likely_files.length} likely file${
            ticket.likely_files.length === 1 ? "" : "s"
          }${comments.length > 0 ? ` · ${comments.length} comment${comments.length === 1 ? "" : "s"}` : ""}`}
        >
          <Tag className="size-[18px]" strokeWidth={1.8} />
        </MetaChip>
      </div>

      {ticket.state === "review" && run?.phase === "running" && (
        <p className="mt-3 flex items-center gap-1.5 text-[11.5px] text-ink-faint">
          <Eye className="size-3.5" strokeWidth={1.8} />
          {run.profile === "reviewer" ? "The reviewer is taking a look" : run.label}
        </p>
      )}

      {ticket.state === "in_progress" && run && (
        <div className="mt-3">
          <RunActivity run={run} />
          {/*
           * The card is in progress and nothing is running on it. That is not a
           * ticket state to invent (a stall is not a blocker), so the card offers
           * the one move a person can make: send the work to review, where the
           * diff is waiting, and let its own timeline say why.
           */}
          {run.phase !== "running" && onMove && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onMove("review");
              }}
              title="Nothing is running on this card. The worktree and its diff are still here."
              className="mt-2 rounded-md border border-line-strong/70 bg-surface px-2 py-1 text-[11.5px] font-medium text-ink-soft hover:bg-muted hover:text-ink"
            >
              Move to review
            </button>
          )}
        </div>
      )}

      {blocked && (
        <p className="mt-3 line-clamp-2 rounded-md bg-danger-soft px-2.5 py-1.5 text-[12px] leading-snug text-danger-ink">
          {ticket.blocker_kind === "needs_human" ? "Needs you: " : "Question: "}
          {ticket.blocker_reason}
        </p>
      )}

      {isDraft && (
        <p className="mt-3 text-[11.5px] leading-snug text-ink-faint">
          Draft · {gaps.length ? `needs ${gaps.join(", ")}` : "needs confirming"}
        </p>
      )}
    </Card>
  );
}
