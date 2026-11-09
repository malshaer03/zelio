import { Coins, Eye, GitBranch, GitPullRequest } from "lucide-react";

import {
  checkSpecGaps,
  type AgentRunRecord,
  type RunStatus,
  type State,
  type Ticket,
} from "../lib/api";
import { cn, formatRunCost } from "../lib/utils";
import { RunActivity } from "./run-activity";
import { Card } from "./ui/card";

const RUN_LABELS: Record<RunStatus["phase"], string> = {
  running: "Run in progress",
  done: "Run complete",
  failed: "Run failed",
  cancelled: "Run cancelled",
  stalled: "Run stalled",
};

const RUN_TONES: Record<RunStatus["phase"], string> = {
  running: "bg-info-soft text-info-ink",
  done: "bg-success-soft text-success-ink",
  failed: "bg-danger-soft text-danger-ink",
  cancelled: "bg-muted text-ink-soft",
  stalled: "bg-warning-soft text-warning-ink",
};

function pullRequestNumber(url?: string | null): string | null {
  return url?.match(/\/pull\/(\d+)(?:[/?#]|$)/)?.[1] ?? null;
}

function cardRunPhase(
  run?: RunStatus,
  runRecord?: AgentRunRecord | null,
): RunStatus["phase"] | null {
  const phase = run?.phase ?? runRecord?.state;
  if (!phase) return null;
  return phase === "completed" ? "done" : phase;
}

export function TicketCard({
  ticket,
  run,
  runRecord,
  runCost,
  onOpen,
  onMove,
}: {
  ticket: Ticket;
  run?: RunStatus;
  runRecord?: AgentRunRecord | null;
  /** Aggregate ticket spend from the board snapshot. */
  runCost?: number;
  onOpen?: () => void;
  onMove?: (to: State) => void;
}) {
  const isDraft = ticket.state === "proposed";
  const gaps = isDraft ? checkSpecGaps(ticket) : [];
  const blocked = ticket.state === "blocked" && Boolean(ticket.blocker_reason);
  const prNumber = pullRequestNumber(ticket.pr_url);
  const runPhase = cardRunPhase(run, runRecord);
  const profile = ticket.profile?.trim() || null;
  // The recorded value only: a ticket with no branch yet shows no chip rather
  // than the guess this card used to print.
  const branch = ticket.branch ? ticket.branch : null;
  const reportedCosts = [runCost, run?.tokens?.cost].filter(
    (cost): cost is number => typeof cost === "number" && Number.isFinite(cost) && cost >= 0,
  );
  const cost = reportedCosts.length > 0 ? Math.max(...reportedCosts) : null;
  const hasMetadata = Boolean(profile || branch || cost !== null);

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
      {(prNumber || runPhase) && (
        <div className="mb-3 flex min-w-0 items-center justify-between gap-3">
          {prNumber ? (
            <span
              className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-soft"
              data-ticket-pr={prNumber}
            >
              <GitPullRequest className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
              <span>PR #{prNumber}</span>
              {ticket.state === "review" && (
                <span
                  className="ml-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-ink-soft"
                  data-mergeability={ticket.mergeability ?? "unknown"}
                >
                  {ticket.mergeability ?? "Unknown"}
                </span>
              )}
            </span>
          ) : (
            <span className="min-w-0 flex-1" aria-hidden="true" />
          )}
          {runPhase && (
            <span
              className={cn(
                "shrink-0 rounded-full px-2.5 py-1 text-[11.5px] leading-none font-medium",
                RUN_TONES[runPhase],
              )}
              data-run-status={runPhase}
            >
              {RUN_LABELS[runPhase]}
            </span>
          )}
        </div>
      )}

      <h3 className="text-[16.5px] leading-snug font-semibold tracking-[-0.01em] break-words text-ink">
        {ticket.title}
      </h3>

      {ticket.state === "review" && run?.phase === "running" && (
        <p className="mt-3 flex items-center gap-1.5 text-[11.5px] text-ink-faint">
          <Eye className="size-3.5" strokeWidth={1.8} />
          {run.profile === "reviewer" ? "The reviewer is taking a look" : run.label}
        </p>
      )}

      {ticket.state === "in_progress" && run && (
        <div className="mt-3">
          <RunActivity run={run} showCost={false} />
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

      {hasMetadata && (
        <div className="mt-4 flex min-w-0 items-center gap-3 border-t border-line pt-3">
          {profile && (
            <div className="flex min-w-0 shrink items-center gap-2" data-ticket-assignee={profile}>
              <span
                className="grid size-7 shrink-0 place-items-center rounded-full bg-brand text-[11px] font-semibold text-white"
                aria-hidden="true"
              >
                {profile.slice(0, 1).toUpperCase()}
              </span>
              <span className="truncate text-[12.5px] text-ink-soft">{profile}</span>
            </div>
          )}

          {(branch || cost !== null) && (
            <div className="ml-auto flex min-w-0 items-center gap-3 text-[11.5px] text-ink-faint">
              {branch && (
                <span
                  className="flex min-w-0 items-center gap-1.5"
                  data-ticket-branch={branch}
                  aria-label={`Branch ${branch}`}
                >
                  <GitBranch className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                  <span className="max-w-[112px] truncate font-mono">{branch}</span>
                </span>
              )}
              {cost !== null && (
                <span
                  className="flex shrink-0 items-center gap-1.5 tabular-nums"
                  data-ticket-cost={cost}
                  title={`Total run spend: ${formatRunCost(cost)}`}
                >
                  <Coins className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                  <span>{formatRunCost(cost)}</span>
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
