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
import { columnForState } from "./columns";
import { HarnessIcon } from "./harness-icon";
import { TicketRepoChip } from "./repo-chip";
import { RunActivity } from "./run-activity";
import { Card } from "./ui/card";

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
  statusEdge = false,
}: {
  ticket: Ticket;
  run?: RunStatus;
  runRecord?: AgentRunRecord | null;
  runCost?: number;
  agentProfile?: AgentProfile;
  onOpen?: () => void;
  onMove?: (to: State) => void;
  /** Draws the status column's accent on the left edge. Opt-in: the desktop board already shows status. */
  statusEdge?: boolean;
}) {
  const isDraft = ticket.state === "proposed";
  // Cancelled has no column, so its card keeps no data-column and gets the neutral edge.
  const column = statusEdge ? columnForState(ticket.state) : undefined;
  const gaps = isDraft ? checkSpecGaps(ticket) : [];
  const prNumber = ticket.pr_url?.match(/\/pull\/(\d+)(?:[/?#]|$)/)?.[1];
  const reportedCosts = [runCost, run?.tokens?.cost].filter(
    (cost): cost is number => typeof cost === "number" && Number.isFinite(cost) && cost >= 0,
  );
  const cost = reportedCosts.length ? Math.max(...reportedCosts) : null;
  const thinking = ticket.thinking ?? agentProfile?.thinking;
  const runHarness = runRecord?.harness?.trim() || "";
  const runModel = runRecord ? runRecord.model?.trim() || "" : "";
  const chip =
    "glass-chip inline-flex min-w-0 items-center gap-1.5 rounded-md py-[3px] pr-2 pl-1.5 font-mono text-[11px] text-ink-soft";

  return (
    <Card
      data-column={column?.id}
      className={cn(
        "group cursor-pointer p-3.5 transition-[background-color,border-color,box-shadow] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
        statusEdge && "ticket-status-edge",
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
        <p className="font-mono text-[11.5px] text-ink-faint">{ticket.id}</p>
        <div className="ml-auto flex flex-wrap justify-end gap-1.5">
          {thinking && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-medium",
                thinkingColor(thinking),
              )}
              title="Thinking level"
              data-thinking-level={thinking}
            >
              <Brain className="size-3 shrink-0" aria-hidden="true" />
              {thinking}
            </span>
          )}
        </div>
      </div>
      <h3 className="mt-1.5 text-[15.5px] leading-snug font-medium tracking-[-0.01em] break-words text-ink">
        {ticket.title}
      </h3>
      {ticket.branch && (
        <p
          className="mt-1 flex min-w-0 items-center gap-1.5 font-mono text-[11.5px] text-ink-faint"
          data-ticket-branch={ticket.branch}
          aria-label={`Branch ${ticket.branch}`}
          title={ticket.branch}
        >
          <GitBranch className="size-3 shrink-0 opacity-70" aria-hidden="true" />
          <span className="truncate">{ticket.branch}</span>
        </p>
      )}
      {ticket.goal && (
        <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-ink-soft">{ticket.goal}</p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-1.5 empty:hidden">
        <TicketRepoChip ticket={ticket} />
        {ticket.profile && (
          <span className={chip} data-ticket-assignee={ticket.profile}>
            <Bot className="size-3.5 shrink-0" aria-hidden="true" />
            {ticket.profile}
          </span>
        )}
        {runHarness && (
          <span className={chip} data-ticket-harness={runHarness} title="Harness of the latest run">
            <HarnessIcon harness={runHarness} />
            {runHarness}
          </span>
        )}
        {runModel && (
          <span className={chip} data-ticket-model={runModel} title="Model of the latest run">
            {runModel}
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
      </div>

      {ticket.state === "review" && run?.phase === "running" && (
        <p className="mt-3 flex items-center gap-1.5 font-mono text-[11.5px] text-ink-faint">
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
              className="glass-chip mt-2 rounded-md px-2 py-1 text-[11.5px] font-medium text-ink-soft hover:border-[var(--glass-line-strong)] hover:text-ink"
            >
              Move to review
            </button>
          )}
        </div>
      )}
      {ticket.state === "blocked" && ticket.blocker_reason && (
        <p className="mt-3 line-clamp-3 rounded-lg border border-danger-line/70 bg-danger-soft/70 px-3 py-2 text-[12.5px] leading-snug text-danger-ink">
          <span className="font-semibold">
            {ticket.blocker_kind === "needs_human" ? "Needs you: " : "Question: "}
          </span>
          {ticket.blocker_reason}
        </p>
      )}
      {ticket.state === "todo" && ticket.quick && (
        <p className="mt-3 line-clamp-2 text-[11.5px] leading-snug text-ink-faint">
          {ticket.prepare_error
            ? `Needs you: ${ticket.prepare_error}`
            : // Drafted already: what holds it now is the tickets it waits on.
              ticket.depends_on?.length && checkSpecGaps(ticket).length === 0
              ? "Waiting on other tickets"
              : "Drafting"}
        </p>
      )}
      {isDraft && (
        <p className="mt-3 text-[11.5px] leading-snug text-ink-faint">
          Draft · {gaps.length ? `needs ${gaps.join(", ")}` : "needs confirming"}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--glass-line)] pt-2.5 font-mono text-[11px] text-ink-faint">
        <span className="inline-flex items-center gap-1.5" title={ticket.updated_at}>
          <Clock className="size-3" aria-hidden="true" />
          Updated {relativeTime(ticket.updated_at)}
        </span>
        {prNumber && (
          <span className="inline-flex items-center gap-1.5" data-ticket-pr={prNumber}>
            <GitPullRequest className="size-3" aria-hidden="true" />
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
            <MessageSquare className="size-3" aria-hidden="true" />
            {ticket.comment_count}
          </span>
        )}
      </div>
    </Card>
  );
}
