import type { ReactNode } from "react";
import { CalendarDays, CircleUserRound, Eye, Flag, Tag } from "lucide-react";

import { checkSpecGaps, type Comment, type RunStatus, type State, type Ticket } from "../lib/api";
import { cn } from "../lib/utils";
import { RunActivity } from "./run-activity";
import { Card } from "./ui/card";

function MetaChip({
  title,
  tone,
  children,
}: {
  title: string;
  tone?: "danger" | "accent";
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={cn(
        "grid size-8 place-items-center rounded-lg border border-[#ededed] bg-white text-[#8a8a8a]",
        tone === "danger" && "border-red-200 text-red-500",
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
  const blocked = ticket.state === "blocked" && Boolean(ticket.blocker_reason);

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

      <div className="mt-3 flex items-center gap-2">
        <MetaChip title={ticket.profile ? `Assigned to ${ticket.profile}` : "Unassigned"}>
          <CircleUserRound className="size-[18px]" strokeWidth={1.8} />
        </MetaChip>
        <MetaChip title={`Created ${createdLabel(ticket.created_at)}`}>
          <CalendarDays className="size-[18px]" strokeWidth={1.8} />
        </MetaChip>
        <MetaChip
          title={blocked ? `Blocked: ${ticket.blocker_reason}` : "No blocker"}
          tone={blocked ? "danger" : undefined}
        >
          <Flag className="size-[18px]" strokeWidth={1.8} />
        </MetaChip>
        <MetaChip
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
              className="mt-2 rounded-md border border-line-strong/70 bg-white px-2 py-1 text-[11.5px] font-medium text-ink-soft hover:bg-[#f5f5f5] hover:text-ink"
            >
              Move to review
            </button>
          )}
        </div>
      )}

      {blocked && (
        <p className="mt-3 line-clamp-2 rounded-md bg-red-50 px-2.5 py-1.5 text-[12px] leading-snug text-red-700">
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
