import { useEffect, useRef } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CircleDot,
  FileText,
  MessageSquare,
  X,
} from "lucide-react";

import type { Comment, RunStatus, Ticket } from "../lib/api";
import { cn } from "../lib/utils";
import { columnForState } from "./columns";
import { RunTrace } from "./run-activity";
import { Badge } from "./ui/badge";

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
    className: "border-blue-200/80 bg-blue-50/70 text-blue-950",
    icon: "text-blue-700",
  },
  blocker: {
    label: "Blocker",
    Icon: AlertTriangle,
    className: "border-red-200/80 bg-red-50/80 text-red-950",
    icon: "text-red-700",
  },
  done: {
    label: "Done",
    Icon: CheckCircle2,
    className: "border-emerald-200/80 bg-emerald-50/70 text-emerald-950",
    icon: "text-emerald-700",
  },
  system: {
    label: "System",
    Icon: MessageSquare,
    className: "border-line bg-canvas text-ink-soft",
    icon: "text-ink-faint",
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
        <Icon className={cn("size-3.5 shrink-0", meta.icon)} />
        <span className="text-[10.5px] font-semibold tracking-wide uppercase">{meta.label}</span>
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

function Info({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[10.5px] font-medium tracking-wide text-ink-faint uppercase">{label}</p>
      <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-soft">{children}</p>
    </div>
  );
}

/** `- item`, `* item`, `1. item` and `1) item` all read as list lines. */
const LIST_LINE = /^(\s*)(?:([-*+])|(\d+[.)]))\s+/;

/**
 * A stored spec field is authored text, not one run-on sentence: keep its
 * line breaks, keep a list marker at the start of its own indented line, and
 * keep URLs clickable. No markdown rendering beyond that.
 */
export function FieldText({ text }: { text: string }) {
  return (
    <div className="space-y-0.5" data-field-text="">
      {text.split(/\r?\n/).map((line, index) => {
        const list = LIST_LINE.test(line);
        return (
          <p
            key={index}
            data-line={list ? "list" : "text"}
            className={cn(
              "whitespace-pre-wrap break-words",
              // The hanging indent keeps wrapped text under the item, not under
              // the marker, while the marker stays the first thing on the line.
              list && "-indent-3 pl-3",
            )}
          >
            {line.length > 0 ? <TextWithLinks text={line} /> : "\u00a0"}
          </p>
        );
      })}
    </div>
  );
}

/** One labelled spec field, spaced away from its neighbours. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div data-ticket-field={label} className="rounded-lg border border-line bg-surface px-3 py-2.5">
      <p className="text-[10.5px] font-semibold tracking-wide text-ink-faint uppercase">{label}</p>
      <div className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">{children}</div>
    </div>
  );
}

/** The ticket's own spec: status, any blocker, and each field as its own block. */
export function TicketFields({ ticket }: { ticket: Ticket }) {
  const blocked =
    ticket.state === "blocked" && Boolean(ticket.blocker_reason || ticket.blocker_unblock);

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-2 gap-3">
        <Info label="Status">{ticket.state.replaceAll("_", " ")}</Info>
        <Info label="Profile">{ticket.profile ?? "unassigned"}</Info>
      </div>

      {blocked && (
        <div
          data-ticket-field="Blocker"
          className="rounded-lg border border-red-200/80 bg-red-50/80 px-3 py-2.5 text-red-950"
        >
          <p className="text-[10.5px] font-semibold tracking-wide text-red-700 uppercase">
            {ticket.blocker_kind === "needs_human" ? "Needs you" : "Blocked"}
          </p>
          {ticket.blocker_reason && (
            <div className="mt-1 text-[12.5px] leading-relaxed">
              <FieldText text={ticket.blocker_reason} />
            </div>
          )}
          {ticket.blocker_unblock && (
            <div className="mt-2">
              <p className="text-[10.5px] font-semibold tracking-wide text-red-700 uppercase">
                Unblock
              </p>
              <div className="mt-1 text-[12.5px] leading-relaxed">
                <FieldText text={ticket.blocker_unblock} />
              </div>
            </div>
          )}
        </div>
      )}

      <Field label="Goal">
        <FieldText text={ticket.goal || "No goal recorded."} />
      </Field>
      <Field label="Out of scope">
        <FieldText text={ticket.out_of_scope || "Nothing recorded."} />
      </Field>
      <Field label="Acceptance">
        <FieldText text={ticket.acceptance || "Nothing recorded."} />
      </Field>
      <Field label="Likely files">
        {ticket.likely_files.length > 0 ? (
          <div className="space-y-0.5 font-mono text-[11.5px]" data-field-text="">
            {ticket.likely_files.map((file) => (
              <p key={file} className="whitespace-pre-wrap break-words">
                {file}
              </p>
            ))}
          </div>
        ) : (
          <FieldText text="None predicted." />
        )}
      </Field>
    </div>
  );
}

/**
 * The ticket as a right-hand panel, beside the board rather than over it.
 *
 * The board stays readable while a ticket is open, and the panel is a sibling
 * in the flex row for the same reason the orchestrator is: a person reading a
 * ticket should not lose the context that put it in front of them. The
 * orchestrator and this panel share the right edge — a ticket is the thing
 * being looked at, so it takes the edge while it is open and hands it back
 * when it closes.
 */
export function TicketPanel({
  ticket,
  comments,
  run,
  onClose,
}: {
  ticket: Ticket;
  comments: Comment[];
  run?: RunStatus;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  const column = columnForState(ticket.state);

  useEffect(() => {
    opener.current = document.activeElement;
    panel.current?.focus();
    return () => {
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A dialog owns Escape while it is open: the new-task wizard sits over
      // this panel, and one key must not close both surfaces.
      if (document.querySelector('[aria-modal="true"]')) return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside
      ref={panel}
      data-ticket-panel={ticket.id}
      data-column={column?.id}
      data-state={ticket.state}
      aria-labelledby="ticket-panel-title"
      tabIndex={-1}
      className="flex min-h-0 w-[420px] shrink-0 flex-col border-l border-line bg-surface outline-none max-[900px]:w-[86vw]"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="grid size-6 place-items-center rounded-md bg-canvas" aria-hidden>
          <CircleDot className="size-3.5 text-ink-soft" />
        </span>
        <span className="font-mono text-[11px] text-ink-faint">{ticket.id}</span>
        <Badge variant="soft" size="sm" className="capitalize">
          {ticket.state.replaceAll("_", " ")}
        </Badge>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto grid size-7 shrink-0 place-items-center rounded-md text-ink-faint hover:bg-[#f1f1f3] hover:text-ink"
          aria-label="Close ticket panel"
        >
          <X className="size-4" />
        </button>
      </header>

      <div className="shrink-0 border-b border-line px-4 py-3">
        <h2 id="ticket-panel-title" className="text-[15px] leading-snug font-semibold text-ink">
          {ticket.title}
        </h2>
        <p className="mt-1 text-[12px] text-ink-faint">
          {ticket.profile ?? "unassigned"} · {comments.length} typed event
          {comments.length === 1 ? "" : "s"} · not a chat thread
        </p>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <section aria-labelledby="ticket-spec-heading">
          <div className="flex items-center gap-1.5 px-1">
            <FileText className="size-3.5 text-ink-faint" />
            <h3
              id="ticket-spec-heading"
              className="text-[11px] font-semibold tracking-wide text-ink-soft uppercase"
            >
              Spec
            </h3>
          </div>
          <div className="mt-1.5 rounded-xl border border-line bg-canvas p-3">
            <TicketFields ticket={ticket} />
          </div>
        </section>

        <section aria-labelledby="ticket-activity-heading">
          <div className="flex items-center gap-1.5 px-1">
            <Activity className="size-3.5 text-ink-faint" />
            <h3
              id="ticket-activity-heading"
              className="text-[11px] font-semibold tracking-wide text-ink-soft uppercase"
            >
              Activity
            </h3>
            <span className="ml-auto text-[11px] text-ink-faint">{run ? run.phase : "no run"}</span>
          </div>
          {/*
           * The run's trace, not its terminal tail. The key is the run id, so a
           * retry starts a fresh list instead of continuing the failed one.
           */}
          <div className="mt-1.5 rounded-xl border border-line bg-canvas p-3">
            <RunTrace key={run?.runId || "no-run"} run={run} />
          </div>
        </section>

        <section className="space-y-2" aria-labelledby="ticket-timeline-heading">
          <div className="flex items-center gap-1.5 px-1">
            <MessageSquare className="size-3.5 text-ink-faint" />
            <h3
              id="ticket-timeline-heading"
              className="text-[11px] font-semibold tracking-wide text-ink-soft uppercase"
            >
              Timeline
            </h3>
          </div>
          {comments.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-[12.5px] text-ink-faint">
              Nothing recorded yet. Decisions, blockers and finished work will appear here.
            </p>
          ) : (
            comments.map((comment) => (
              <CommentPreview key={comment.id} comment={comment} compact={false} />
            ))
          )}
        </section>
      </div>
    </aside>
  );
}
