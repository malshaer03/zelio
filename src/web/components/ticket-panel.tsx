import { useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Eye,
  FileCode2,
  FileText,
  MessageSquare,
  X,
} from "lucide-react";

import type { AgentProfile, Comment, RunStatus, Ticket } from "../lib/api";
import { cn } from "../lib/utils";
import { CommentComposer } from "./comment-composer";
import { columnForState } from "./columns";
import { RunTrace } from "./run-activity";
import { Badge } from "./ui/badge";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "./ui/drawer";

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
  comment: {
    label: "Comment",
    Icon: MessageSquare,
    className: "border-line bg-surface text-ink",
    icon: "text-ink-faint",
  },
  review: {
    label: "Review",
    Icon: Eye,
    className: "border-[#ddd3ff] bg-[#f7f4ff] text-ink",
    icon: "text-[#6747f3]",
  },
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
        <span className="ml-auto text-[10.5px] opacity-60">
          {comment.author === "user" ? "you" : comment.author}
        </span>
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

export type TicketTab = "overview" | "activity" | "changes" | "specs";

export interface TicketPanelProps {
  ticket: Ticket;
  comments: Comment[];
  run?: RunStatus;
  onClose: () => void;
  /** Agents a comment can mention; omitted in tests that do not render the composer. */
  profiles?: AgentProfile[];
  /** Posting a comment is a server round-trip, so the composer can show it. */
  onComment?: (text: string) => Promise<Comment>;
  /** Tests and future deep links can land on a tab other than Overview. */
  initialTab?: TicketTab;
}

/**
 * The ticket as a shadcn drawer on the right edge. Vaul owns the overlay, the
 * focus trap, Escape and the slide; this wrapper only decides which edge and
 * how wide. The panel's content is kept separate so the board stays testable
 * without a portal.
 */
export function TicketDrawer({
  ticket,
  comments,
  run,
  profiles,
  onComment,
  onClose,
}: TicketPanelProps) {
  return (
    <Drawer
      open
      direction="right"
      // The drawer is for reading, not swiping. Without this, a horizontal drag
      // on the text starts the close gesture before a selection can happen.
      handleOnly
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent>
        <DrawerTitle className="sr-only">Ticket {ticket.id}</DrawerTitle>
        <DrawerDescription className="sr-only">
          {ticket.title} — overview, activity, changes and specs
        </DrawerDescription>
        <TicketPanel
          ticket={ticket}
          comments={comments}
          run={run}
          profiles={profiles}
          onComment={onComment}
          onClose={onClose}
        />
      </DrawerContent>
    </Drawer>
  );
}

/** The contents of the ticket drawer, with no portal around it. */
export function TicketPanel({
  ticket,
  comments,
  run,
  profiles = [],
  onComment,
  onClose,
  initialTab = "overview",
}: TicketPanelProps) {
  const column = columnForState(ticket.state);
  const [tab, setTab] = useState<TicketTab>(initialTab);
  const files = ticket.likely_files;
  const tabs: { id: TicketTab; label: string; count?: number }[] = [
    { id: "overview", label: "Overview" },
    { id: "activity", label: "Activity", count: comments.length },
    { id: "changes", label: "Changes", count: files.length },
    { id: "specs", label: "Specs" },
  ];

  return (
    <div
      data-ticket-panel={ticket.id}
      data-column={column?.id}
      data-state={ticket.state}
      aria-labelledby="ticket-panel-title"
      className="flex min-h-0 flex-1 flex-col bg-surface"
    >
      <header className="flex shrink-0 items-start gap-3 px-5 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11.5px] text-ink-faint">{ticket.id}</span>
            <Badge variant="soft" size="sm" className="uppercase tracking-wide">
              {ticket.state.replaceAll("_", " ")}
            </Badge>
          </div>
          <h2
            id="ticket-panel-title"
            className="mt-1 truncate text-[19px] leading-tight font-bold tracking-[-0.01em] text-ink"
          >
            {ticket.title}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full text-ink-faint hover:bg-[#f1f1f3] hover:text-ink"
          aria-label="Close ticket panel"
        >
          <X className="size-5" />
        </button>
      </header>

      <div
        role="tablist"
        aria-label="Ticket sections"
        className="flex shrink-0 items-end gap-5 overflow-x-auto border-b border-line px-5"
        onKeyDown={(event) => {
          if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
          event.preventDefault();
          const index = tabs.findIndex((item) => item.id === tab);
          const step = event.key === "ArrowRight" ? 1 : -1;
          setTab(tabs[(index + step + tabs.length) % tabs.length]!.id);
        }}
      >
        {tabs.map((item) => {
          const active = item.id === tab;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(item.id)}
              className={cn(
                "relative flex shrink-0 items-center gap-1.5 pt-1 pb-2.5 text-[11px] font-semibold tracking-[0.08em] uppercase transition-colors",
                active
                  ? "text-[#5b3df5] after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-[#5b3df5]"
                  : "text-ink-faint hover:text-ink-soft",
              )}
            >
              {item.label}
              {item.count !== undefined && item.count > 0 && (
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[10px] tabular-nums",
                    active ? "bg-[#eeeaff] text-[#5b3df5]" : "bg-[#f1f1f3] text-ink-faint",
                  )}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === "overview" && (
          <OverviewTab ticket={ticket} comments={comments} run={run} files={files} />
        )}
        {tab === "activity" && (
          <ActivityTab comments={comments} run={run} profiles={profiles} onComment={onComment} />
        )}
        {tab === "changes" && <ChangesTab files={files} />}
        {tab === "specs" && (
          <div className="px-5 py-5">
            <TicketFields ticket={ticket} />
          </div>
        )}
      </div>
    </div>
  );
}

function OverviewTab({
  ticket,
  comments,
  run,
  files,
}: {
  ticket: Ticket;
  comments: Comment[];
  run?: RunStatus;
  files: string[];
}) {
  const summary = comments.toReversed().find((comment) => comment.type === "done")?.text;
  const timeline = run
    ? `Started ${ago(new Date(run.startedAt).toISOString())}`
    : `Updated ${ago(ticket.updated_at)}`;

  return (
    <div className="space-y-5 px-5 py-5">
      <dl className="grid grid-cols-2 gap-x-5 gap-y-5">
        <Fact label="Assignee">
          <span className="flex items-center gap-2">
            <span className="size-4 rounded-full bg-[#6d4aff]" aria-hidden />
            {ticket.profile ?? "Unassigned"}
          </span>
        </Fact>
        <Fact label="Timeline">{timeline}</Fact>
        <Fact label="Branch">
          <span className="font-mono text-[12.5px] text-[#5b3df5]">zelio/{ticket.id}</span>
        </Fact>
        <Fact label="Files">{files.length} predicted</Fact>
      </dl>

      <section>
        <h3 className="flex items-center gap-1.5 text-[11px] font-bold tracking-[0.08em] text-ink uppercase">
          <Bot className="size-4 text-ink-soft" />
          Agent summary
        </h3>
        <div className="mt-2 rounded-xl bg-canvas px-4 py-3 text-[13px] leading-relaxed text-ink-soft">
          {summary ? <FieldText text={summary} /> : "No agent summary recorded yet."}
        </div>
      </section>

      <section>
        <div className="flex items-center gap-1.5">
          <FileCode2 className="size-4 text-ink-soft" />
          <h3 className="text-[11px] font-bold tracking-[0.08em] text-ink uppercase">
            File changes
          </h3>
          <span className="ml-auto text-[11px] text-ink-faint">predicted, not the diff</span>
        </div>
        <div className="mt-2 rounded-xl border border-line bg-surface p-3">
          {files.length > 0 ? (
            <ul className="space-y-1 font-mono text-[11.5px] text-ink-soft">
              {files.map((file) => (
                <li key={file} className="truncate" title={file}>
                  {file}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px] text-ink-faint">No files predicted.</p>
          )}
          <p className="mt-2 border-t border-line pt-2 text-[11.5px] text-ink-faint">
            The diff attaches when this card reaches Review.
          </p>
        </div>
      </section>
    </div>
  );
}

function ActivityTab({
  comments,
  run,
  profiles = [],
  onComment,
}: {
  comments: Comment[];
  run?: RunStatus;
  profiles?: AgentProfile[];
  onComment?: (text: string) => Promise<Comment>;
}) {
  const reviewing = run?.phase === "running" && run.profile === "reviewer";
  return (
    <div className="flex min-h-full flex-col px-5 py-5">
      <div className="space-y-4">
        <section>
          <div className="flex items-center gap-1.5">
            <Activity className="size-4 text-ink-soft" />
            <h3 className="text-[11px] font-bold tracking-[0.08em] text-ink uppercase">Run</h3>
            <span className="ml-auto text-[11px] text-ink-faint">{run ? run.phase : "no run"}</span>
          </div>
          {reviewing && (
            <p className="mt-2 flex items-center gap-1.5 rounded-lg bg-[#f7f4ff] px-2.5 py-1.5 text-[12px] text-[#6747f3]">
              <Eye className="size-3.5" strokeWidth={1.8} />
              The reviewer is taking a look.
            </p>
          )}
          {/* The run's trace, not its terminal tail. The key belongs to the run,
              so a retry starts a fresh list instead of continuing the old one. */}
          <div className="mt-2 rounded-xl border border-line bg-canvas p-3">
            <RunTrace key={run?.runId || "no-run"} run={run} />
          </div>
        </section>

        <section className="space-y-2">
          <div className="flex items-center gap-1.5">
            <MessageSquare className="size-4 text-ink-soft" />
            <h3 className="text-[11px] font-bold tracking-[0.08em] text-ink uppercase">Comments</h3>
            <span className="ml-auto text-[11px] text-ink-faint">
              {comments.length} event{comments.length === 1 ? "" : "s"}
            </span>
          </div>
          {comments.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-[12.5px] text-ink-faint">
              Nothing recorded yet. Mention @developer or @reviewer to start with a comment.
            </p>
          ) : (
            comments.map((comment) => (
              <CommentPreview key={comment.id} comment={comment} compact={false} />
            ))
          )}
        </section>
      </div>

      {onComment && (
        <div className="sticky bottom-0 z-10 -mx-5 mt-auto border-t border-line bg-surface px-5 pt-3 pb-4">
          <CommentComposer profiles={profiles} onSubmit={onComment} />
        </div>
      )}
    </div>
  );
}

function ChangesTab({ files }: { files: string[] }) {
  return (
    <div className="space-y-3 px-5 py-5">
      <p className="text-[12.5px] leading-relaxed text-ink-soft">
        The diff is not loaded into this drawer yet. These are the files the ticket predicted it
        would touch.
      </p>
      {files.length > 0 ? (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {files.map((file) => (
            <li key={file} className="flex items-center gap-2 px-3 py-2.5">
              <FileText className="size-3.5 shrink-0 text-ink-faint" />
              <span className="truncate font-mono text-[12px] text-ink-soft" title={file}>
                {file}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-[12.5px] text-ink-faint">
          No files predicted for this ticket.
        </p>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[10.5px] font-bold tracking-[0.08em] text-ink-faint uppercase">
        {label}
      </dt>
      <dd className="mt-1 text-[13px] text-ink">{children}</dd>
    </div>
  );
}

function ago(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86_400)}d ago`;
}
