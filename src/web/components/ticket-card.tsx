import { Paperclip, UserRound } from "lucide-react";

import { checkSpecGaps, type Comment, type RunStatus, type State, type Ticket } from "../lib/api";
import { cn } from "../lib/utils";
import { RunActivity } from "./run-activity";
import { Card } from "./ui/card";

/**
 * There is no avatar field yet, so a profile gets a stable placeholder face
 * rather than a real image. Hashing the name means the same person keeps the
 * same face across cards and reloads, which is enough to scan the board.
 */
const FACES = ["👩🏽‍💻", "👨🏼‍💻", "👩🏻‍🎨", "🧑🏽‍🚀", "👨🏿‍🔧", "👩🏼‍🔬"];

function faceFor(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index++) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0;
  }
  return FACES[Math.abs(hash) % FACES.length] ?? "🧑";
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
  const inProgress = ticket.state === "in_progress";

  return (
    <Card
      className={cn(
        "group relative cursor-pointer overflow-hidden p-5 transition-shadow",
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
      {inProgress && (
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 w-[4px] rounded-l-[15px] bg-[#3b76f6]"
        />
      )}

      <h3 className="text-[16px] leading-[1.35] font-semibold tracking-[-0.01em] break-words text-ink">
        {ticket.title}
      </h3>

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
              className="mt-2 rounded-md border border-line-strong/70 bg-white px-2 py-1 text-[11.5px] font-medium text-ink-soft hover:bg-[#f1f5f9] hover:text-ink"
            >
              Move to review
            </button>
          )}
        </div>
      )}

      {ticket.state === "blocked" && ticket.blocker_reason && (
        <div className="mt-3 rounded-lg bg-red-50 px-3 py-2.5">
          <p className="text-[10.5px] font-bold tracking-[0.06em] text-red-700 uppercase">
            {ticket.blocker_kind === "needs_human" ? "Needs you" : "Question"}
          </p>
          <p className="mt-1 line-clamp-3 text-[12.5px] leading-relaxed text-red-900/85">
            {ticket.blocker_reason}
          </p>
        </div>
      )}

      {isDraft && (
        <div className="mt-3 rounded-lg border border-dashed border-line-strong/80 bg-white/45 px-3 py-2">
          <p className="text-[10.5px] font-bold tracking-[0.06em] text-ink-faint uppercase">
            Draft
          </p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-ink-soft">
            {gaps.length ? `Needs ${gaps.join(", ")}` : "Needs confirming"}
          </p>
        </div>
      )}

      <div className="mt-5 flex items-center gap-2">
        <span className="id-tone rounded-md px-2 py-1 font-mono text-[11px] font-medium">
          {ticket.id}
        </span>
        {ticket.state === "queued" && (
          <span className="text-[11px] font-medium text-ink-faint">queued</span>
        )}

        <div className="ml-auto flex items-center gap-2.5 text-ink-faint">
          {comments.length > 0 && (
            <span
              className="inline-flex items-center gap-1 text-[11.5px] font-medium tabular-nums"
              title={`${comments.length} ${comments.length === 1 ? "comment" : "comments"}`}
            >
              <Paperclip className="size-3.5" strokeWidth={1.8} />
              {comments.length}
            </span>
          )}

          <span
            className="grid size-6 shrink-0 place-items-center rounded-full text-[17px] leading-none"
            role="img"
            aria-label={ticket.profile ? `Assigned to ${ticket.profile}` : "Unassigned"}
            title={ticket.profile ?? "Unassigned"}
          >
            {ticket.profile ? (
              faceFor(ticket.profile)
            ) : (
              <span className="grid size-6 place-items-center rounded-full bg-[#f1f5f9] text-ink-faint">
                <UserRound className="size-3.5" strokeWidth={1.8} />
              </span>
            )}
          </span>
        </div>
      </div>
    </Card>
  );
}
