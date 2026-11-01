import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, MessageSquare, X } from "lucide-react";

import type { Comment, Ticket } from "../lib/api";
import { cn } from "../lib/utils";

/** Keep PR and issue URLs clickable without turning comments into HTML. */
function TextWithLinks({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s]+)/g).map((part, index) =>
        /^https?:\/\//.test(part) ? (
          <a
            key={`${part}-${index}`}
            href={part}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
            onClick={(event) => event.stopPropagation()}
          >
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}

const META = {
  decision: {
    label: "Decision",
    Icon: MessageSquare,
    className: "border-info-line/80 bg-info-surface/70 text-ink",
    accent: "text-info-ink",
  },
  blocker: {
    label: "Blocker",
    Icon: AlertTriangle,
    className: "border-danger-line/80 bg-danger-surface/80 text-ink",
    accent: "text-danger-ink",
  },
  done: {
    label: "Done",
    Icon: CheckCircle2,
    className: "border-ok-line/80 bg-ok-surface/70 text-ink",
    accent: "text-ok-ink",
  },
  system: {
    label: "System",
    Icon: MessageSquare,
    className: "border-line bg-canvas text-ink-soft",
    accent: "text-ink-faint",
  },
} as const;

/** One typed event, compact on a card and full in the timeline. */
export function CommentPreview({
  comment,
  compact = true,
}: {
  comment: Comment;
  compact?: boolean;
}) {
  const meta = META[comment.type];
  const Icon = meta.Icon;

  return (
    <div
      className={cn("rounded-lg border px-2.5 py-2", meta.className)}
      data-comment-type={comment.type}
    >
      <div className="flex items-center gap-1.5">
        <Icon className={cn("size-3.5 shrink-0", meta.accent)} />
        <span className={cn("text-[10.5px] font-semibold tracking-wide uppercase", meta.accent)}>
          {meta.label}
        </span>
        {comment.blocker_kind === "needs_human" && (
          <span className="rounded-full border border-current/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase">
            Needs you
          </span>
        )}
        <span className="ml-auto text-[10.5px] opacity-60">{comment.author}</span>
      </div>
      <p
        className={cn(
          "mt-1 whitespace-pre-wrap text-[12.5px] leading-relaxed",
          compact && "line-clamp-2",
        )}
      >
        <TextWithLinks text={comment.text} />
      </p>
    </div>
  );
}

/** The ticket's typed history, opened from its card. */
export function TicketTimeline({
  ticket,
  comments,
  onClose,
}: {
  ticket: Ticket;
  comments: Comment[];
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    opener.current = document.activeElement;
    panel.current?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ticket-timeline-title"
        tabIndex={-1}
        className="flex max-h-[84vh] w-full max-w-[620px] flex-col rounded-xl border border-line bg-surface shadow-xl outline-none"
      >
        <header className="flex items-start gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="font-mono text-[11px] text-ink-faint">{ticket.id}</p>
            <h2
              id="ticket-timeline-title"
              className="mt-0.5 text-[14px] leading-snug font-semibold text-ink"
            >
              {ticket.title}
            </h2>
            <p className="mt-1 text-[12px] text-ink-faint">
              {comments.length} typed event{comments.length === 1 ? "" : "s"} · not a chat thread
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto grid size-7 shrink-0 place-items-center rounded-md text-ink-faint hover:bg-subtle hover:text-ink"
            aria-label="Close ticket timeline"
          >
            <X className="size-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
          {comments.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-[12.5px] text-ink-faint">
              Nothing recorded yet. Decisions, blockers and finished work will appear here.
            </p>
          ) : (
            comments.map((comment) => (
              <CommentPreview key={comment.id} comment={comment} compact={false} />
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
