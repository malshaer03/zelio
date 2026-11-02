import { FileCode2, UserRound } from "lucide-react";

import { checkSpecGaps, type Comment, type RunStatus, type State, type Ticket } from "../lib/api";
import { cn } from "../lib/utils";
import { CommentPreview } from "./ticket-timeline";
import { RunActivity } from "./run-activity";
import { Badge } from "./ui/badge";
import { Card, CardFooter, CardHeader, CardTitle } from "./ui/card";

export function TicketCard({
  ticket,
  run,
  comments = [],
  onOpen,
  onMove,
}: {
  ticket: Ticket;
  run?: RunStatus;
  comments?: Comment[];
  onOpen?: () => void;
  onMove?: (to: State) => void;
}) {
  const isDraft = ticket.state === "proposed";
  const gaps = isDraft ? checkSpecGaps(ticket) : [];
  const latest = comments.at(-1);

  return (
    <Card
      className={cn(
        "group cursor-pointer transition-shadow",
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
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle className={cn(isDraft && "text-ink-soft")}>{ticket.title}</CardTitle>
          <span className="mt-0.5 shrink-0 font-mono text-[11px] text-ink-faint">{ticket.id}</span>
        </div>

        {ticket.goal && (
          <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink-soft">
            {ticket.goal}
          </p>
        )}
      </CardHeader>

      {ticket.state === "in_progress" && run && (
        <div className="px-3.5 pb-2.5">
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
              className="mt-1.5 rounded-md border border-line-strong/70 bg-white px-2 py-1 text-[11.5px] font-medium text-ink-soft hover:bg-[#f1f1f3] hover:text-ink"
            >
              Move to review
            </button>
          )}
        </div>
      )}

      {latest && (
        <div className="px-3.5 pb-2.5">
          <CommentPreview comment={latest} />
        </div>
      )}

      {(ticket.state === "blocked" || isDraft) && (
        <div className="px-3.5 pb-2.5">
          {ticket.state === "blocked" && ticket.blocker_reason && (
            <div className="rounded-lg border border-red-200/70 bg-red-50/80 px-2.5 py-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11.5px] font-semibold tracking-wide text-red-700 uppercase">
                  {ticket.blocker_kind === "needs_human" ? "Needs you" : "Question"}
                </span>
              </div>
              <p className="mt-1 line-clamp-3 text-[12.5px] leading-relaxed text-red-900/85">
                {ticket.blocker_reason}
              </p>
            </div>
          )}

          {isDraft && (
            <div className="rounded-lg border border-dashed border-line-strong/80 bg-white/45 px-2.5 py-2">
              <p className="text-[11.5px] font-semibold tracking-wide text-ink-faint uppercase">
                Draft
              </p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
                {gaps.length ? `Needs ${gaps.join(", ")}` : "Needs confirming"}
              </p>
            </div>
          )}
        </div>
      )}

      <CardFooter>
        {ticket.profile ? (
          <span className="inline-flex items-center gap-1.5">
            <UserRound className="size-3.5" />
            {ticket.profile}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-ink-faint">
            <UserRound className="size-3.5" />
            unassigned
          </span>
        )}

        {ticket.likely_files.length > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <FileCode2 className="size-3.5" />
            {ticket.likely_files.length}
          </span>
        )}

        <span className="ml-auto">
          {ticket.state === "queued" && <Badge variant="outline">queued</Badge>}
          {ticket.state === "review" && <Badge variant="soft">diff ready</Badge>}
          {ticket.state === "blocked" && ticket.blocker_kind === "needs_human" && (
            <Badge variant="danger">waits on you</Badge>
          )}
        </span>
      </CardFooter>
    </Card>
  );
}
