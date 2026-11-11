import {
  Bot,
  Brain,
  Clock,
  Coins,
  Eye,
  GitBranch,
  GitPullRequest,
  MessageSquare,
} from "lucide-react";

import {
  checkSpecGaps,
  type AgentProfile,
  type AgentRunRecord,
  type RunStatus,
  type State,
  type Ticket,
} from "../lib/api";
import { cn, formatRunCost } from "../lib/utils";
import { RunActivity } from "./run-activity";
import { Card } from "./ui/card";

const STATE_LABELS: Record<State, string> = {
  proposed: "Draft",
  todo: "To do",
  queued: "Queued",
  in_progress: "In progress",
  blocked: "Blocked",
  review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};
const RUN_LABELS: Record<RunStatus["phase"], string> = {
  running: "Run in progress",
  done: "Run complete",
  failed: "Run failed",
  cancelled: "Run cancelled",
  stalled: "Run stalled",
};

const STATE_COLORS: Record<State, string> = {
  proposed: "bg-muted text-ink-soft",
  todo: "bg-brand-soft text-brand-soft-ink",
  queued: "bg-brand-soft text-brand-soft-ink",
  in_progress: "bg-brand-soft text-brand-soft-ink",
  blocked: "bg-danger-soft text-danger-ink",
  review: "bg-warning-soft text-warning-ink",
  done: "bg-success-soft text-success-ink",
  cancelled: "bg-muted text-ink-soft",
};

function thinkingColor(level: string): string {
  if (level === "high" || level === "xhigh" || level === "max")
    return "bg-danger-soft text-danger-ink";
  if (level === "medium") return "bg-warning-soft text-warning-ink";
  if (level === "low" || level === "minimal") return "bg-success-soft text-success-ink";
  return "bg-muted text-ink-soft";
}

function relativeTime(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "Unknown";
  const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export function TicketCard({
  ticket,
  run,
  runRecord,
  runCost,
  agentProfile,
  onOpen,
  onMove,
}: {
  ticket: Ticket;
  run?: RunStatus;
  runRecord?: AgentRunRecord | null;
  runCost?: number;
  agentProfile?: AgentProfile;
  onOpen?: () => void;
  onMove?: (to: State) => void;
}) {
  const isDraft = ticket.state === "proposed";
  const gaps = isDraft ? checkSpecGaps(ticket) : [];
  const prNumber = ticket.pr_url?.match(/\/pull\/(\d+)(?:[/?#]|$)/)?.[1];
  const phase = run?.phase ?? (runRecord?.state === "completed" ? "done" : runRecord?.state);
  const reportedCosts = [runCost, run?.tokens?.cost].filter(
    (cost): cost is number => typeof cost === "number" && Number.isFinite(cost) && cost >= 0,
  );
  const cost = reportedCosts.length ? Math.max(...reportedCosts) : null;
  const thinking = ticket.thinking ?? agentProfile?.thinking;
  const chip =
    "inline-flex min-w-0 items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-[11.5px] text-ink-soft";

  return (
    <Card
      className={cn(
        "group cursor-pointer p-3 transition-shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
        isDraft && "card-draft",
        !isDraft && "hover:card-surface-hover",
      )}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen?.();
        }
      }}
      aria-label={`Open ${ticket.id} timeline`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <p className="text-[12px] font-medium text-ink-faint">{ticket.id}</p>
        <div className="ml-auto flex flex-wrap justify-end gap-1.5">
          {ticket.state !== "review" && (
            <span
              className={cn(
                "rounded-md px-2 py-1 text-[11.5px] font-medium",
                STATE_COLORS[ticket.state],
              )}
              data-ticket-status={ticket.state}
            >
              {STATE_LABELS[ticket.state]}
            </span>
          )}
          {thinking && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium",
                thinkingColor(thinking),
              )}
              title="Thinking level"
              data-thinking-level={thinking}
            >
              <Brain className="size-3.5 shrink-0" aria-hidden="true" />
              {thinking}
            </span>
          )}
        </div>
      </div>
      <h3 className="mt-1 text-[16.5px] leading-snug font-semibold tracking-[-0.01em] break-words text-ink">
        {ticket.title}
      </h3>
      {ticket.goal && (
        <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink-soft">{ticket.goal}</p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {ticket.profile && (
          <span className={chip} data-ticket-assignee={ticket.profile}>
            <Bot className="size-3.5 shrink-0" aria-hidden="true" />
            {ticket.profile}
          </span>
        )}
        {phase && phase !== "done" && (
          <span className={chip} data-run-status={phase}>
            {RUN_LABELS[phase]}
          </span>
        )}
        {agentProfile?.model && (
          <span className={chip} title="Model">
            {agentProfile.model}
          </span>
        )}
        {cost !== null && (
          <span
            className={chip}
            data-ticket-cost={cost}
            title={`Total run spend: ${formatRunCost(cost)}`}
          >
            <Coins className="size-3.5 shrink-0" aria-hidden="true" />
            {formatRunCost(cost)}
          </span>
        )}
        {ticket.branch && (
          <span
            className={chip}
            data-ticket-branch={ticket.branch}
            aria-label={`Branch ${ticket.branch}`}
          >
            <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="max-w-[112px] truncate font-mono">{ticket.branch}</span>
          </span>
        )}
      </div>

      {ticket.state === "review" && run?.phase === "running" && (
        <p className="mt-3 flex items-center gap-1.5 text-[11.5px] text-ink-faint">
          <Eye className="size-3.5" />
          {run.profile === "reviewer" ? "The reviewer is taking a look" : run.label}
        </p>
      )}
      {ticket.state === "in_progress" && run && (
        <div className="mt-3">
          <RunActivity run={run} showCost={false} />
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
      {ticket.state === "blocked" && ticket.blocker_reason && (
        <p className="mt-3 line-clamp-2 rounded-md bg-danger-soft px-2.5 py-1.5 text-[12px] leading-snug text-danger-ink">
          {ticket.blocker_kind === "needs_human" ? "Needs you: " : "Question: "}
          {ticket.blocker_reason}
        </p>
      )}
      {ticket.state === "todo" && ticket.quick && (
        <p className="mt-3 text-[11.5px] leading-snug text-ink-faint">
          {ticket.prepare_error ? "Needs you" : "Drafting"}
        </p>
      )}
      {isDraft && (
        <p className="mt-3 text-[11.5px] leading-snug text-ink-faint">
          Draft · {gaps.length ? `needs ${gaps.join(", ")}` : "needs confirming"}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2 text-[11.5px] text-ink-faint">
        <span className="inline-flex items-center gap-1.5" title={ticket.updated_at}>
          <Clock className="size-3.5" aria-hidden="true" />
          Updated {relativeTime(ticket.updated_at)}
        </span>
        {prNumber && (
          <span className="inline-flex items-center gap-1.5" data-ticket-pr={prNumber}>
            <GitPullRequest className="size-3.5" aria-hidden="true" />
            PR #{prNumber}
            {ticket.state === "review" && (
              <span data-mergeability={ticket.mergeability ?? "unknown"}>
                {ticket.mergeability ?? "Unknown"}
              </span>
            )}
          </span>
        )}
        {ticket.comment_count !== undefined && (
          <span
            className="ml-auto inline-flex items-center gap-1.5"
            aria-label={`${ticket.comment_count} comments`}
          >
            <MessageSquare className="size-3.5" aria-hidden="true" />
            {ticket.comment_count}
          </span>
        )}
      </div>
    </Card>
  );
}
