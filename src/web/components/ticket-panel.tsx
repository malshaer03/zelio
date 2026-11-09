import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  ChevronDown,
  Eye,
  FileCode2,
  FileText,
  GitBranch,
  MessageSquare,
  NotebookPen,
  PanelRightClose,
  Settings,
  Trash2,
  X,
} from "lucide-react";

import { canTransition } from "../../db/lifecycle.js";
import { pullRequestUrlIn } from "../../run/pull-request.js";
import { hasWorkflow, type StageWorkflow } from "../../run/workflow.js";
import type {
  AgentProfile,
  AgentRunRecord,
  Comment,
  DiffFile,
  DiffSummary,
  RunStatus,
  State,
  Ticket,
} from "../lib/api";
import { cn, formatRunCost } from "../lib/utils";
import { CommentComposer } from "./comment-composer";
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
  comment: {
    label: "Comment",
    Icon: MessageSquare,
    className: "border-line bg-surface text-ink",
    icon: "text-ink-faint",
  },
  review: {
    label: "Review",
    Icon: Eye,
    className: "border-brand/30 bg-brand-soft text-ink",
    icon: "text-brand-soft-ink",
  },
  decision: {
    label: "Decision",
    Icon: MessageSquare,
    className: "border-info-line bg-info-soft text-info-ink",
    icon: "text-info-ink",
  },
  blocker: {
    label: "Blocker",
    Icon: AlertTriangle,
    className: "border-danger-line bg-danger-soft text-danger-ink",
    icon: "text-danger-ink",
  },
  done: {
    label: "Done",
    Icon: CheckCircle2,
    className: "border-success-line bg-success-soft text-success-ink",
    icon: "text-success-ink",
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

/** One quiet spec block. No boxes: the label is the separator. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section data-ticket-field={label} className="border-b border-line/70 pb-3 last:border-0">
      <p className="text-[10px] font-semibold tracking-[0.08em] text-ink-faint uppercase">
        {label}
      </p>
      <div className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">{children}</div>
    </section>
  );
}

/** The ticket's own spec, without the status/assignee chrome the overview carries. */
export function TicketFields({ ticket }: { ticket: Ticket }) {
  const blocked =
    ticket.state === "blocked" && Boolean(ticket.blocker_reason || ticket.blocker_unblock);

  return (
    <div className="space-y-4">
      {ticket.prepare_error && (
        <section
          data-ticket-field="Prepare"
          className="rounded-lg border border-warning-line bg-warning-soft px-3 py-2.5 text-warning-ink"
        >
          <p className="text-[10px] font-semibold tracking-[0.08em] uppercase">Spec pass failed</p>
          <div className="mt-1 text-[12.5px] leading-relaxed">
            <FieldText text={ticket.prepare_error} />
          </div>
          <p className="mt-1 text-[11px] leading-snug">
            It will try again on the next allocation pass.
          </p>
        </section>
      )}

      {blocked && (
        <section
          data-ticket-field="Blocker"
          className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2.5 text-danger-ink"
        >
          <p className="text-[10px] font-semibold tracking-[0.08em] text-danger-ink uppercase">
            {ticket.blocker_kind === "needs_human" ? "Needs you" : "Blocked"}
          </p>
          {ticket.blocker_reason && (
            <div className="mt-1 text-[12.5px] leading-relaxed">
              <FieldText text={ticket.blocker_reason} />
            </div>
          )}
          {ticket.blocker_unblock && (
            <div className="mt-2">
              <p className="text-[10px] font-semibold tracking-[0.08em] text-danger-ink uppercase">
                Unblock
              </p>
              <div className="mt-1 text-[12.5px] leading-relaxed">
                <FieldText text={ticket.blocker_unblock} />
              </div>
            </div>
          )}
        </section>
      )}

      <Field label="Goal">
        <FieldText text={ticket.goal || "No goal recorded."} />
      </Field>
      {(ticket.context ?? []).length > 0 && (
        <Field label="Context">
          <div className="space-y-0.5 text-[12px] leading-relaxed" data-field-text="">
            {(ticket.context ?? []).map((line) => (
              <p key={line} className="whitespace-pre-wrap break-words">
                {line}
              </p>
            ))}
          </div>
        </Field>
      )}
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

type RailTab = "comments" | "activity" | "spec" | "settings";

const CONVERSATION_TYPES = new Set<Comment["type"]>(["comment", "review"]);

const isConversation = (comment: Comment) => CONVERSATION_TYPES.has(comment.type);

function pullRequestUrl(ticket: Ticket, comments: Comment[]): string | null {
  if (ticket.pr_url) return ticket.pr_url;
  // Old boards stored the fact only in the timeline: the manager's system
  // comment, or the done comment an agent reports its PR in.
  for (const comment of comments.toReversed()) {
    if (comment.type !== "system" && comment.type !== "done") continue;
    const url = pullRequestUrlIn(comment.text);
    if (url) return url;
  }
  return null;
}

export interface TicketPanelProps {
  ticket: Ticket;
  comments: Comment[];
  run?: RunStatus;
  /** The latest stored run, which is where its tokens live after it ends. */
  runRecord?: AgentRunRecord | null;
  /** Actual changes from the latest run that left one. */
  diff?: DiffSummary | null;
  /** The In Progress instructions, used when this ticket has no run snapshot. */
  workflow?: StageWorkflow;
  onClose: () => void;
  /** Agents a comment can mention; omitted in tests that do not render the composer. */
  profiles?: AgentProfile[];
  /** Posting a comment is a server round-trip, so the composer can show it. */
  onComment?: (text: string) => Promise<Comment>;
  /** Deleting is the one destructive write this panel can make. */
  onDelete?: () => Promise<void>;
  /** A touch move control; the panel is the only place a phone can move a card. */
  onMove?: (to: State) => void;
  /** False while the Mac is offline; the move row and delete are disabled. */
  canWrite?: boolean;
  /** False on a phone: the tunnel allowlist does not include ticket deletion. */
  canDelete?: boolean;
  /** Tests can choose the first rail tab. */
  initialRail?: RailTab;
  /** Where a manager suggestion goes to be applied. Absent in tests. */
  onOpenWorkflows?: () => void;
}

/**
 * A near-full-screen ticket surface: the ticket is the page, the comments and
 * events are a rail, and the diff takes over the main area when opened.
 */
export function TicketDrawer(props: TicketPanelProps) {
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKey);
    };
  }, [props.onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgb(16_18_25/0.38)] p-0 sm:p-3 md:p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ticket-panel-title"
        className="flex h-[100dvh] min-h-0 w-full flex-col overflow-hidden border-0 bg-surface pt-[env(safe-area-inset-top)] shadow-2xl sm:h-[92vh] sm:w-[min(1400px,96vw)] sm:rounded-2xl sm:border sm:border-line sm:pt-0"
      >
        <TicketPanel {...props} />
      </div>
    </div>,
    document.body,
  );
}

export function TicketPanel({
  ticket,
  comments,
  run,
  runRecord,
  diff,
  workflow,
  profiles = [],
  onComment,
  onDelete,
  onMove,
  canWrite = true,
  canDelete = true,
  onClose,
  initialRail,
  onOpenWorkflows,
}: TicketPanelProps) {
  const column = columnForState(ticket.state);
  const [rail, setRail] = useState<RailTab>(
    initialRail ?? (ticket.state === "review" ? "comments" : "activity"),
  );
  const [railOpen, setRailOpen] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 1024,
  );
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffPath, setDiffPath] = useState<string | null>(null);
  const openDiff = (path?: string) => {
    if (!diff || diff.files.length === 0) return;
    setDiffPath(path ?? diff.files[0]?.path ?? null);
    setDiffOpen(true);
  };

  return (
    <div
      data-ticket-panel={ticket.id}
      data-column={column?.id}
      data-state={ticket.state}
      aria-labelledby="ticket-panel-title"
      className="flex min-h-0 flex-1 flex-col bg-surface"
    >
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4">
        <button
          type="button"
          onClick={onClose}
          aria-label="Back to board"
          className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-faint hover:bg-muted hover:text-ink"
        >
          <ArrowLeft className="size-4" strokeWidth={1.8} />
        </button>
        <span className="shrink-0 text-[12.5px] font-medium text-ink-faint">Board</span>
        <span className="text-[12.5px] text-line-strong">/</span>
        <span className="truncate font-mono text-[11.5px] text-ink-soft">{ticket.id}</span>
        <Badge variant="soft" size="sm" className="shrink-0 uppercase tracking-wide">
          {ticket.state.replaceAll("_", " ")}
        </Badge>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ticket panel"
            className="grid size-8 place-items-center rounded-lg text-ink-faint hover:bg-muted hover:text-ink"
          >
            <X className="size-4" />
          </button>
        </div>
      </header>

      {onMove ? (
        <div className="flex items-center gap-2 overflow-x-auto border-b border-line px-4 py-2 sm:hidden">
          <span className="shrink-0 text-[10.5px] font-semibold tracking-[0.08em] text-ink-faint uppercase">
            Move
          </span>
          {(["todo", "in_progress", "blocked", "review", "done"] as State[])
            .filter((to) => canTransition(ticket.state, to))
            .map((to) => (
              <button
                key={to}
                type="button"
                data-move-to={to}
                disabled={!canWrite}
                onClick={() => onMove(to)}
                className="shrink-0 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink-soft active:bg-picked disabled:opacity-40"
              >
                {columnForState(to)?.label ?? to}
              </button>
            ))}
        </div>
      ) : null}

      <h1 id="ticket-panel-title" className="sr-only">
        {ticket.title}
      </h1>

      <div className="relative flex min-h-0 flex-1">
        <main className={cn("min-w-0 flex-1", diffOpen ? "overflow-hidden" : "overflow-y-auto")}>
          {diffOpen && diff ? (
            <DiffView diff={diff} initialPath={diffPath} onBack={() => setDiffOpen(false)} />
          ) : (
            <Overview
              ticket={ticket}
              comments={comments}
              run={run}
              runRecord={runRecord}
              diff={diff}
              workflow={workflow}
              profiles={profiles}
              onOpenDiff={openDiff}
              onOpenRail={(tab) => {
                setRail(tab);
                setRailOpen(true);
              }}
            />
          )}
        </main>

        <TicketRail
          rail={rail}
          onRail={setRail}
          open={railOpen}
          onOpenChange={setRailOpen}
          comments={comments}
          run={run}
          runRecord={runRecord}
          profiles={profiles}
          onComment={onComment}
          onDelete={onDelete}
          canWrite={canWrite}
          canDelete={canDelete}
          ticket={ticket}
          onOpenWorkflows={onOpenWorkflows}
        />
      </div>
    </div>
  );
}

function Overview({
  ticket,
  comments,
  run,
  runRecord,
  diff,
  workflow,
  profiles,
  onOpenDiff,
  onOpenRail,
}: {
  ticket: Ticket;
  comments: Comment[];
  run?: RunStatus;
  runRecord?: AgentRunRecord | null;
  diff?: DiffSummary | null;
  workflow?: StageWorkflow;
  profiles: AgentProfile[];
  onOpenDiff: () => void;
  onOpenRail: (tab: RailTab) => void;
}) {
  const prUrl = pullRequestUrl(ticket, comments);
  // Printed verbatim from the ticket: no `zelio/<id>` guess when nothing is recorded.
  const branch = ticket.branch ? ticket.branch : null;
  // The ticket's own effort wins; without one the panel shows what the assigned
  // profile will actually run at, so this row is never a lie about the run.
  const assignedProfile = profiles.find((candidate) => candidate.name === ticket.profile);
  const effort = ticket.thinking ?? assignedProfile?.thinking;
  const predicted = ticket.likely_files.length;
  const cost = runCost(run, runRecord);
  const runState =
    run?.phase ?? runRecord?.state ?? (diff && diff.files.length > 0 ? "finished" : "not started");
  const runLabel = runState === "done" ? "completed" : runState;
  const runSucceeded = runState === "done" || runState === "completed" || runState === "finished";
  // The run's own copy wins: an edit made after it started must not rewrite the
  // instructions the agent actually read.
  const active = run?.workflow;
  const configured = active ? true : workflow ? hasWorkflow(workflow) : false;
  const checks = active?.checks ?? workflow?.checks ?? [];
  const allowTicketChecks = active?.allowTicketChecks ?? workflow?.allowTicketChecks ?? true;
  const skipped = comments.filter(
    (comment) => comment.type === "decision" && /^skipped\b/i.test(comment.text.trim()),
  );

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-8 sm:py-7">
      <h2 className="max-w-3xl text-[24px] leading-[1.2] font-semibold tracking-[-0.02em] text-ink">
        {ticket.title}
      </h2>
      {prUrl && (
        <a
          href={prUrl}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open pull request on GitHub: ${prUrl}`}
          className="mt-3 inline-flex max-w-full items-center gap-2 text-[13px] font-medium text-brand-soft-ink hover:underline"
        >
          <svg
            viewBox="0 0 98 96"
            aria-hidden="true"
            className="size-4 shrink-0 fill-current text-ink"
          >
            <path d="M41.4395 69.3848C28.8066 67.8535 19.9062 58.7617 19.9062 46.9902C19.9062 42.2051 21.6289 37.0371 24.5 33.5918C23.2559 30.4336 23.4473 23.7344 24.8828 20.959C28.7109 20.4805 33.8789 22.4902 36.9414 25.2656C40.5781 24.1172 44.4062 23.543 49.0957 23.543C53.7852 23.543 57.6133 24.1172 61.0586 25.1699C64.0254 22.4902 69.2891 20.4805 73.1172 20.959C74.457 23.543 74.6484 30.2422 73.4043 33.4961C76.4668 37.1328 78.0937 42.0137 78.0937 46.9902C78.0937 58.7617 69.1934 67.6621 56.3691 69.2891C59.623 71.3945 61.8242 75.9883 61.8242 81.252L61.8242 91.2051C61.8242 94.0762 64.2168 95.7031 67.0879 94.5547C84.4102 87.9512 98 70.6289 98 49.1914C98 22.1074 75.9883 6.69539e-07 48.9043 4.309e-07C21.8203 1.92261e-07 -1.9479e-07 22.1074 -4.3343e-07 49.1914C-6.20631e-07 70.4375 13.4941 88.0469 31.6777 94.6504C34.2617 95.6074 36.75 93.8848 36.75 91.3008L36.75 83.6445C35.4102 84.2188 33.6875 84.6016 32.1562 84.6016C25.8398 84.6016 22.1074 81.1563 19.4277 74.7441C18.375 72.1602 17.2266 70.6289 15.0254 70.3418C13.877 70.2461 13.4941 69.7676 13.4941 69.1934C13.4941 68.0449 15.4082 67.1836 17.3223 67.1836C20.0977 67.1836 22.4902 68.9063 24.9785 72.4473C26.8926 75.2227 28.9023 76.4668 31.2949 76.4668C33.6875 76.4668 35.2187 75.6055 37.4199 73.4043C39.0469 71.7773 40.291 70.3418 41.4395 69.3848Z" />
          </svg>
          <span className="shrink-0 text-ink">Pull request</span>
          <span className="min-w-0 truncate">{prUrl.replace(/^https?:\/\//, "")}</span>
        </a>
      )}
      {ticket.goal && (
        <div className="mt-2.5 max-w-3xl text-[13px] leading-relaxed text-ink-soft">
          <FieldText text={ticket.goal} />
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2 text-[12px] text-ink-soft">
        <Badge variant="soft">{ticket.state.replaceAll("_", " ")}</Badge>
        {ticket.profile && (
          <span className="rounded-full border border-line px-2.5 py-1">{ticket.profile}</span>
        )}
        {assignedProfile?.model && (
          <span className="rounded-full border border-line px-2.5 py-1">
            {assignedProfile.model}
          </span>
        )}
        <span>Updated {relativeTime(ticket.updated_at)}</span>
      </div>

      <nav aria-label="Ticket sections" className="mt-6 flex flex-wrap gap-1 border-b border-line">
        <span
          aria-current="page"
          className="border-b-2 border-brand px-3 py-2 text-[13px] font-medium text-ink"
        >
          Overview
        </span>
        <button
          type="button"
          onClick={onOpenDiff}
          disabled={!diff?.files.length}
          className="px-3 py-2 text-[13px] text-ink-soft hover:text-ink disabled:opacity-40"
        >
          Code changes
        </button>
        <button
          type="button"
          onClick={() => onOpenRail("activity")}
          className="px-3 py-2 text-[13px] text-ink-soft hover:text-ink"
        >
          Activity
        </button>
        <button
          type="button"
          onClick={() => onOpenRail("comments")}
          className="px-3 py-2 text-[13px] text-ink-soft hover:text-ink"
        >
          Comments ({comments.filter(isConversation).length})
        </button>
      </nav>

      <div className="mt-4 grid gap-3">
        {prUrl && (
          <section
            className="rounded-xl border border-line bg-surface p-4"
            aria-label="Review summary"
          >
            <h3 className="text-[14px] font-semibold text-ink">Review summary</h3>
            <a
              href={prUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-block text-[13px] font-medium text-brand-soft-ink hover:underline"
            >
              {prUrl.match(/\/pull\/(\d+)/)?.[1]
                ? `PR #${prUrl.match(/\/pull\/(\d+)/)?.[1]}`
                : "Open pull request"}{" "}
              ↗
            </a>
          </section>
        )}
        <section className="rounded-xl border border-line bg-surface p-4" aria-label="Brief">
          <h3 className="text-[14px] font-semibold text-ink">Brief</h3>
          <div className="mt-2 text-[13px] leading-relaxed text-ink-soft">
            <FieldText text={ticket.goal || "No goal recorded."} />
          </div>
        </section>
        <section
          className="rounded-xl border border-line bg-surface p-4"
          aria-label="Acceptance criteria"
        >
          <h3 className="text-[14px] font-semibold text-ink">Acceptance criteria</h3>
          <div className="mt-2 text-[13px] leading-relaxed text-ink-soft">
            <FieldText text={ticket.acceptance || "Nothing recorded."} />
          </div>
        </section>
      </div>

      <div className="mt-4 overflow-hidden rounded-xl border border-line bg-surface">
        <section aria-label="Work" className="px-4 py-4 sm:px-5">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-[13px] font-semibold tracking-wide text-ink uppercase">
              Run details
            </h3>
            <p className="text-right text-[12px] text-ink-soft">Changes and ownership</p>
          </div>
          <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2 md:grid-cols-3">
            <Fact label="Files">
              {diff && diff.files.length > 0
                ? `${diff.files.length} changed`
                : `${predicted} predicted`}
            </Fact>
            {assignedProfile?.model && <Fact label="Model">{assignedProfile.model}</Fact>}
            {assignedProfile?.harness && <Fact label="Harness">{assignedProfile.harness}</Fact>}
            <Fact label="Assignee">
              <span className="flex items-center gap-2">
                <span
                  className="grid size-5 place-items-center rounded-full bg-brand text-[10px] font-semibold text-white"
                  aria-hidden
                >
                  {ticket.profile?.slice(0, 1).toUpperCase()}
                </span>
                {ticket.profile ?? "Unassigned"}
              </span>
            </Fact>
            {effort && (
              <Fact label="Effort">
                <span className="capitalize">{effort}</span>
                {ticket.thinking && (
                  <span className="text-[11px] font-normal text-ink-faint">
                    {" "}
                    · chosen by the planner
                  </span>
                )}
              </Fact>
            )}
          </dl>
        </section>

        <section aria-label="Execution" className="border-t border-line px-4 py-4 sm:px-5">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-[13px] font-semibold tracking-wide text-ink uppercase">
              Execution
            </h3>
            <p className="text-right text-[12px] text-ink-soft">Git and agent activity</p>
          </div>
          <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
            <Fact label="Branch" className="sm:col-start-1 sm:row-start-1">
              <span
                className="flex items-center gap-2 font-mono text-[14px] text-brand-soft-ink"
                data-ticket-branch={branch ?? undefined}
              >
                <GitBranch className="size-4 shrink-0" strokeWidth={1.8} />
                {branch ?? "—"}
              </span>
            </Fact>
            <div className="flex items-center gap-2 sm:col-start-1 sm:row-start-2">
              {runSucceeded ? (
                <CheckCircle2 className="size-4 text-success-ink" />
              ) : (
                <Activity className="size-4 text-ink-soft" />
              )}
              <dt className="text-[14px] font-medium text-ink-soft">Run</dt>
              <dd className="text-[16px] font-semibold text-ink">{runLabel}</dd>
            </div>
            <div className="flex items-center gap-1.5 sm:col-start-2 sm:row-start-2 sm:justify-self-end">
              <dt className="text-[14px] font-medium text-ink-soft">Cost</dt>
              <dd className="text-[16px] font-semibold text-ink">
                <span
                  data-ticket-cost=""
                  data-cost-live={run?.phase === "running" ? "true" : undefined}
                  title={`What this run's own messages cost. The board total is on the card.`}
                >
                  {formatRunCost(cost)}
                </span>
              </dd>
            </div>
          </dl>
        </section>

        <footer className="flex items-center justify-between gap-4 border-t border-line px-4 py-3 text-[12px] text-ink-soft sm:px-5">
          <time dateTime={ticket.created_at} title={new Date(ticket.created_at).toLocaleString()}>
            Created {relativeTime(ticket.created_at)}
          </time>
          <time
            dateTime={ticket.updated_at}
            title={new Date(ticket.updated_at).toLocaleString()}
            className="text-right"
          >
            Last updated {relativeTime(ticket.updated_at)}
          </time>
        </footer>
      </div>

      <section data-workflow-section className="mt-6">
        <div className="flex items-center gap-1.5">
          <NotebookPen className="size-4 text-ink-soft" />
          <h3 className="text-[12px] font-semibold text-ink">Workflow</h3>
          <span className="ml-auto text-[11px] text-ink-faint">
            {active ? "applied to this run" : configured ? "current settings" : "board defaults"}
          </span>
        </div>
        <div className="mt-2 rounded-lg border border-line bg-canvas px-3 py-2.5">
          {configured ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] font-medium text-ink">In Progress workflow</span>
                {checks.length > 0 ? (
                  checks.map((item) => (
                    <span
                      key={`${item.label}-${item.command}`}
                      title={item.command}
                      className="rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-soft"
                    >
                      {item.label}
                    </span>
                  ))
                ) : (
                  <span className="text-[11.5px] text-ink-faint">no checks configured</span>
                )}
              </div>
              <p className="mt-1.5 text-[11.5px] leading-snug text-ink-faint">
                {allowTicketChecks
                  ? "Checks named on the ticket are also run."
                  : "Only these checks run; a ticket check outside the list is skipped and noted."}
              </p>
            </>
          ) : (
            <p className="text-[12px] leading-snug text-ink-soft">
              Board defaults. The agent follows the ticket and the board&apos;s own rules.
            </p>
          )}
          {skipped.length > 0 && (
            <p
              data-workflow-skipped={skipped.length}
              className="mt-2 rounded-md border border-warning-line bg-warning-soft px-2.5 py-1.5 text-[11.5px] font-medium text-warning-ink"
            >
              {skipped.length} check{skipped.length === 1 ? "" : "s"} skipped — see Activity.
            </p>
          )}
        </div>
      </section>

      <ChangesCard diff={diff} predicted={ticket.likely_files} onOpenDiff={onOpenDiff} />
    </div>
  );
}

/** Long enough to cross the gap between a file row and its preview. */
const PREVIEW_HIDE_GRACE_MS = 400;

function ChangesCard({
  diff,
  predicted,
  onOpenDiff,
}: {
  diff?: DiffSummary | null;
  predicted: string[];
  onOpenDiff: (path?: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<{ file: DiffFile; rect: DOMRect } | null>(null);
  const hideTimer = useRef<number | null>(null);
  const popover = useRef<HTMLDivElement | null>(null);
  const files = diff?.files ?? [];

  const clearTimer = () => {
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  };
  const keep = () => clearTimer();
  const closeSoon = () => {
    clearTimer();
    hideTimer.current = window.setTimeout(() => setPreview(null), PREVIEW_HIDE_GRACE_MS);
  };
  const show = (file: DiffFile, element: HTMLElement) => {
    clearTimer();
    setPreview({ file, rect: element.getBoundingClientRect() });
  };

  useEffect(() => {
    // A scroll anywhere in the panel moves the row the preview is pinned to, so
    // the preview closes. Scrolling inside the preview's own patch pane is the
    // point of the preview, so that one keeps it open on the same file.
    const closeOnScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && popover.current?.contains(target)) return;
      setPreview(null);
    };
    const close = () => setPreview(null);
    window.addEventListener("scroll", closeOnScroll, true);
    window.addEventListener("resize", close);
    return () => {
      clearTimer();
      window.removeEventListener("scroll", closeOnScroll, true);
      window.removeEventListener("resize", close);
    };
  }, []);

  if (!diff || files.length === 0) {
    return (
      <section className="mt-6">
        <div className="flex items-center gap-2">
          <FileCode2 className="size-4 text-ink-soft" />
          <h2 className="text-[12px] font-semibold text-ink">Changes</h2>
        </div>
        <div className="mt-3 rounded-xl border border-dashed border-line-strong bg-surface/60 p-4">
          <p className="text-[12.5px] text-ink-faint">
            {predicted.length > 0
              ? "The diff appears when a run settles."
              : "No changes recorded yet."}
          </p>
          {predicted.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {predicted.map((file) => (
                <span
                  key={file}
                  className="rounded-md bg-muted px-2 py-1 font-mono text-[11px] text-ink-soft"
                >
                  {file}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>
    );
  }

  const shown = expanded ? files : files.slice(0, 4);

  return (
    <section className="mt-6">
      <div className="flex items-center gap-2">
        <FileCode2 className="size-4 text-ink-soft" />
        <h2 className="text-[12px] font-semibold text-ink">Changes</h2>
      </div>

      <div className="mt-3 overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex items-center gap-3 border-b border-line bg-sunken px-4 py-3">
          <span className="grid size-8 place-items-center rounded-lg bg-brand-soft text-brand-soft-ink">
            <FileCode2 className="size-4" strokeWidth={1.8} />
          </span>
          <div>
            <p className="text-[13px] font-semibold text-ink">
              Edited {files.length} file{files.length === 1 ? "" : "s"}
            </p>
            <p className="mt-0.5 text-[11.5px] text-ink-faint">
              <span className="text-success-ink">+{diff.additions}</span>{" "}
              <span className="text-danger-ink">−{diff.deletions}</span>
            </p>
          </div>
        </div>

        <ul className="divide-y divide-line">
          {shown.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                onClick={() => onOpenDiff(file.path)}
                onMouseEnter={(event) => show(file, event.currentTarget)}
                onMouseLeave={closeSoon}
                onFocus={(event) => show(file, event.currentTarget)}
                onBlur={closeSoon}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              >
                <FileText className="size-3.5 shrink-0 text-ink-faint" strokeWidth={1.8} />
                <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink-soft">
                  {file.path}
                </span>
                <span className="shrink-0 text-[11.5px] tabular-nums">
                  <span className="text-success-ink">+{file.additions}</span>{" "}
                  <span className="text-danger-ink">−{file.deletions}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>

        {files.length > 4 && (
          <button
            type="button"
            onClick={() => setExpanded((current) => !current)}
            className="flex w-full items-center gap-1.5 border-t border-line px-4 py-2.5 text-[12px] font-medium text-ink-soft hover:bg-muted hover:text-ink"
          >
            {expanded ? "Show fewer" : `All ${files.length} files`}
            <ChevronDown
              className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
              strokeWidth={1.8}
            />
          </button>
        )}
      </div>

      {preview && (
        <DiffPopover
          container={popover}
          file={preview.file}
          anchor={preview.rect}
          onKeep={keep}
          onClose={closeSoon}
          onOpen={() => {
            setPreview(null);
            onOpenDiff(preview.file.path);
          }}
        />
      )}
    </section>
  );
}

function DiffPopover({
  container,
  file,
  anchor,
  onKeep,
  onClose,
  onOpen,
}: {
  container: RefObject<HTMLDivElement | null>;
  file: DiffFile;
  anchor: DOMRect;
  onKeep: () => void;
  onClose: () => void;
  onOpen: () => void;
}) {
  const width = Math.min(620, window.innerWidth - 24);
  const left = Math.max(12, Math.min(anchor.left, window.innerWidth - width - 12));
  const height = Math.min(390, window.innerHeight - 24);
  const top =
    anchor.bottom + 8 + height > window.innerHeight
      ? Math.max(12, anchor.top - height - 8)
      : anchor.bottom + 8;

  return createPortal(
    <div
      ref={container}
      role="dialog"
      aria-label={`Diff preview for ${file.path}`}
      onMouseEnter={onKeep}
      onMouseLeave={onClose}
      onFocus={onKeep}
      onBlur={onClose}
      style={{ position: "fixed", left, top, width, maxHeight: height }}
      className="z-[60] flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink-soft">
          {file.path}
        </span>
        <span className="text-[11px] tabular-nums">
          <span className="text-success-ink">+{file.additions}</span>{" "}
          <span className="text-danger-ink">−{file.deletions}</span>
        </span>
      </div>
      {/* The pane scrolls on its own; the wheel must not chain to the panel,
          which would close the preview mid-read. */}
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-surface">
        <DiffPatch file={file} maxLines={80} />
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="shrink-0 border-t border-line px-3 py-2 text-left text-[12px] font-medium text-brand-soft-ink hover:bg-muted"
      >
        Open full diff
      </button>
    </div>,
    document.body,
  );
}

function DiffView({
  diff,
  initialPath,
  onBack,
}: {
  diff: DiffSummary;
  initialPath: string | null;
  onBack: () => void;
}) {
  const [selected, setSelected] = useState(initialPath ?? diff.files[0]?.path ?? "");
  const file = diff.files.find((item) => item.path === selected) ?? diff.files[0];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-6">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12.5px] font-medium text-ink-soft hover:bg-muted hover:text-ink"
        >
          <ArrowLeft className="size-4" strokeWidth={1.8} />
          Overview
        </button>
        <span className="text-line-strong">/</span>
        <h2 className="text-[13px] font-semibold text-ink">Changes</h2>
        <span className="ml-auto text-[11.5px] tabular-nums text-ink-faint">
          <span className="text-success-ink">+{diff.additions}</span>{" "}
          <span className="text-danger-ink">−{diff.deletions}</span>
        </span>
      </div>

      <div className="flex min-h-0 flex-1">
        <nav className="w-[250px] shrink-0 overflow-y-auto border-r border-line py-2">
          {diff.files.map((item) => (
            <button
              key={item.path}
              type="button"
              onClick={() => setSelected(item.path)}
              className={cn(
                "flex w-full items-start gap-2 px-3 py-2 text-left transition-colors",
                item.path === file?.path ? "bg-muted" : "hover:bg-muted",
              )}
            >
              <FileText className="mt-0.5 size-3.5 shrink-0 text-ink-faint" strokeWidth={1.8} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-[11.5px] text-ink-soft">
                  {item.path}
                </span>
                <span className="mt-0.5 block text-[10.5px] tabular-nums text-ink-faint">
                  <span className="text-success-ink">+{item.additions}</span>{" "}
                  <span className="text-danger-ink">−{item.deletions}</span>
                </span>
              </span>
            </button>
          ))}
        </nav>

        <div className="min-w-0 flex-1 overflow-auto bg-surface">
          {file ? (
            <DiffPatch file={file} />
          ) : (
            <p className="p-6 text-[12.5px] text-ink-faint">No diff to show.</p>
          )}
        </div>
      </div>
    </div>
  );
}

interface DiffRow {
  kind: "add" | "del" | "context" | "hunk" | "meta";
  old?: number;
  new?: number;
  sign?: string;
  text: string;
}

function diffRows(patch: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (const line of patch.split("\n")) {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (!inHunk) continue;

    if (line.startsWith("+")) {
      rows.push({ kind: "add", new: newLine, sign: "+", text: line.slice(1) });
      newLine += 1;
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", old: oldLine, sign: "-", text: line.slice(1) });
      oldLine += 1;
    } else if (line.startsWith(" ")) {
      rows.push({
        kind: "context",
        old: oldLine,
        new: newLine,
        sign: " ",
        text: line.slice(1),
      });
      oldLine += 1;
      newLine += 1;
    } else if (line.startsWith("\\")) {
      rows.push({ kind: "meta", text: line });
    }
  }

  return rows;
}

function DiffPatch({ file, maxLines }: { file: DiffFile; maxLines?: number }) {
  const all = useMemo(() => diffRows(file.patch), [file.patch]);
  const rows = maxLines ? all.slice(0, maxLines) : all;

  if (all.length === 0) {
    return <p className="p-4 text-[12px] text-ink-faint">Binary or empty diff.</p>;
  }

  return (
    <div className="min-w-max font-mono text-[11.5px] leading-[1.55]">
      {rows.map((row, index) => {
        if (row.kind === "hunk") {
          return (
            <div
              key={index}
              className="border-y border-line bg-sunken px-3 py-1 text-[10.5px] text-ink-faint"
            >
              {row.text}
            </div>
          );
        }
        if (row.kind === "meta") {
          return (
            <div key={index} className="px-3 py-0.5 text-[10.5px] text-ink-faint">
              {row.text}
            </div>
          );
        }
        const add = row.kind === "add";
        const del = row.kind === "del";
        return (
          <div
            key={index}
            className={cn(
              "grid grid-cols-[44px_44px_1fr]",
              add && "bg-success-soft",
              del && "bg-danger-soft",
            )}
          >
            <span className="border-r border-line/60 pr-2 text-right text-ink-faint tabular-nums">
              {row.old ?? ""}
            </span>
            <span className="border-r border-line/60 pr-2 text-right text-ink-faint tabular-nums">
              {row.new ?? ""}
            </span>
            <span
              className={cn(
                "whitespace-pre px-3",
                add && "text-success-ink",
                del && "text-danger-ink",
                !add && !del && "text-ink-soft",
              )}
            >
              {row.sign}
              {row.text}
            </span>
          </div>
        );
      })}
      {maxLines && all.length > maxLines && (
        <div className="px-3 py-1 text-[10.5px] text-ink-faint">
          Preview truncated to {maxLines} lines.
        </div>
      )}
    </div>
  );
}

function TicketRail({
  rail,
  onRail,
  open,
  onOpenChange,
  comments,
  run,
  runRecord,
  profiles,
  onComment,
  onDelete,
  canWrite = true,
  canDelete = true,
  ticket,
  onOpenWorkflows,
}: {
  rail: RailTab;
  onRail: (rail: RailTab) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  comments: Comment[];
  run?: RunStatus;
  runRecord?: AgentRunRecord | null;
  profiles: AgentProfile[];
  onComment?: (text: string) => Promise<Comment>;
  onDelete?: () => Promise<void>;
  canWrite?: boolean;
  canDelete?: boolean;
  ticket: Ticket;
  onOpenWorkflows?: () => void;
}) {
  const conversationCount = comments.filter(isConversation).length;
  const activityCount = comments.length - conversationCount;
  const title =
    rail === "comments"
      ? "Comments"
      : rail === "activity"
        ? "Activity"
        : rail === "spec"
          ? "Spec"
          : "Settings";

  const select = (next: RailTab) => {
    if (open && next === rail) {
      onOpenChange(false);
      return;
    }
    onRail(next);
    onOpenChange(true);
  };

  return (
    <aside
      className={cn(
        "flex min-h-0 shrink-0 border-l border-line bg-sunken",
        open && "absolute inset-0 z-10 sm:static",
      )}
    >
      <div className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-3">
        <RailButton
          label="Comments"
          count={conversationCount}
          active={rail === "comments"}
          onClick={() => select("comments")}
        >
          <MessageSquare className="size-[18px]" strokeWidth={1.8} />
        </RailButton>
        <RailButton
          label="Activity"
          count={activityCount}
          active={rail === "activity"}
          onClick={() => select("activity")}
        >
          <Activity className="size-[18px]" strokeWidth={1.8} />
        </RailButton>
        <RailButton label="Spec" active={rail === "spec"} onClick={() => select("spec")}>
          <FileText className="size-[18px]" strokeWidth={1.8} />
        </RailButton>
        <RailButton
          label="Settings"
          active={rail === "settings"}
          onClick={() => select("settings")}
        >
          <Settings className="size-[18px]" strokeWidth={1.8} />
        </RailButton>
      </div>

      {open && (
        <section className="flex min-w-0 flex-1 flex-col sm:w-[330px] sm:flex-none">
          <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
            <h3 className="text-[12px] font-semibold text-ink">{title}</h3>
            {rail === "comments" && conversationCount > 0 && (
              <span className="rounded-full bg-picked px-1.5 py-0.5 text-[10px] text-ink-faint tabular-nums">
                {conversationCount}
              </span>
            )}
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="Collapse ticket sidebar"
              className="ml-auto grid size-7 place-items-center rounded-md text-ink-faint hover:bg-picked hover:text-ink"
            >
              <PanelRightClose className="size-4" strokeWidth={1.8} />
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {rail === "comments" && (
              <CommentsRail
                comments={comments}
                run={run}
                profiles={profiles}
                onComment={onComment}
              />
            )}
            {rail === "activity" && (
              <ActivityRail
                comments={comments}
                run={run}
                runRecord={runRecord}
                onOpenWorkflows={onOpenWorkflows}
              />
            )}
            {rail === "spec" && (
              <div className="px-4 py-4">
                <TicketFields ticket={ticket} />
              </div>
            )}
            {rail === "settings" && (
              <div className="px-4 py-4">
                <DangerZone
                  ticketId={ticket.id}
                  onDelete={onDelete}
                  canWrite={canWrite}
                  canDelete={canDelete}
                />
              </div>
            )}
          </div>
        </section>
      )}
    </aside>
  );
}

/**
 * The one destructive action on a ticket. Deleting removes the card with its
 * comments and its runs; the worktree and its branch stay on disk, because the
 * branch is the only record of what the work did. A failure is a line in here
 * rather than a closed drawer: the ticket is still there, so the person can
 * read why and try again.
 */
export function DangerZone({
  ticketId,
  onDelete,
  canWrite = true,
  canDelete = true,
  initialConfirm = false,
}: {
  ticketId: string;
  onDelete?: () => Promise<void>;
  canWrite?: boolean;
  canDelete?: boolean;
  /** Tests can start in the confirm state. */
  initialConfirm?: boolean;
}) {
  const [confirming, setConfirming] = useState(initialConfirm);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    // One request per ticket: a second click while it is in flight is the same
    // delete, not a second one.
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await onDelete?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not delete this ticket");
    } finally {
      setDeleting(false);
    }
  };

  const cancel = () => {
    setConfirming(false);
    setError(null);
  };

  if (!canDelete) {
    return (
      <section data-ticket-danger-zone="" aria-label="Danger zone">
        <h4 className="text-[10px] font-bold tracking-[0.08em] text-ink-faint uppercase">
          Danger zone
        </h4>
        <p className="mt-2 rounded-xl border border-line bg-[#fafafa] p-3 text-[12px] leading-relaxed text-ink-soft">
          Deleting a ticket is only available on the Mac. The phone can move it, comment on it, and
          read its timeline.
        </p>
      </section>
    );
  }

  return (
    <section data-ticket-danger-zone="" aria-label="Danger zone">
      <h4 className="text-[10px] font-bold tracking-[0.08em] text-red-700 uppercase">
        Danger zone
      </h4>
      <div className="mt-2 rounded-xl border border-red-200 bg-red-50/60 p-3">
        <p className="text-[12px] leading-relaxed text-red-950">
          {confirming ? (
            <>
              Delete <span className="font-mono">{ticketId}</span> with its comments and runs?
            </>
          ) : (
            <>
              Deleting removes the card with its comments and runs. The worktree and its branch stay
              on disk.
            </>
          )}
        </p>

        {confirming ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={deleting || !canWrite}
              data-delete-confirm=""
              className="flex items-center gap-1.5 rounded-lg bg-red-600 px-2.5 py-1.5 text-[11.5px] font-semibold text-white hover:bg-red-700 disabled:opacity-60"
            >
              <Trash2 className="size-3.5" strokeWidth={1.8} />
              {deleting ? "Deleting…" : `Delete ${ticketId}`}
            </button>
            <button
              type="button"
              onClick={cancel}
              disabled={deleting}
              data-delete-cancel=""
              className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11.5px] font-medium text-ink-soft hover:bg-[#f5f5f5] hover:text-ink disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setConfirming(true);
              setError(null);
            }}
            data-delete-ticket=""
            className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-red-300 bg-surface px-2.5 py-1.5 text-[11.5px] font-semibold text-red-700 hover:bg-red-50"
          >
            <Trash2 className="size-3.5" strokeWidth={1.8} />
            Delete ticket
          </button>
        )}

        {error && (
          <p
            role="alert"
            data-delete-error=""
            className="mt-2 text-[11.5px] leading-snug text-red-800"
          >
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

function RailButton({
  label,
  count,
  active,
  onClick,
  children,
}: {
  label: string;
  count?: number;
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "relative grid size-9 place-items-center rounded-lg transition-colors",
        active ? "bg-picked text-ink" : "text-ink-faint hover:bg-muted hover:text-ink-soft",
      )}
    >
      {children}
      {count !== undefined && count > 0 && (
        <span className="absolute top-1 right-1 size-1.5 rounded-full bg-brand" />
      )}
    </button>
  );
}

function CommentsRail({
  comments,
  run,
  profiles,
  onComment,
}: {
  comments: Comment[];
  run?: RunStatus;
  profiles: AgentProfile[];
  onComment?: (text: string) => Promise<Comment>;
}) {
  const messages = comments.filter(isConversation);
  const reviewing = run?.phase === "running" && run.profile === "reviewer";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {reviewing && (
          <p className="flex items-center gap-1.5 rounded-lg bg-brand-soft px-2.5 py-1.5 text-[12px] text-brand-soft-ink">
            <Eye className="size-3.5" strokeWidth={1.8} />
            The reviewer is taking a look.
          </p>
        )}
        {messages.length === 0 ? (
          <p className="px-1 py-8 text-center text-[12.5px] leading-relaxed text-ink-faint">
            No comments yet. Mention @developer or @reviewer to start with a comment.
          </p>
        ) : (
          messages.map((comment) => <CommentMessage key={comment.id} comment={comment} />)
        )}
      </div>

      {onComment && (
        <div className="shrink-0 border-t border-line bg-sunken p-3">
          <CommentComposer profiles={profiles} onSubmit={onComment} />
        </div>
      )}
    </div>
  );
}

function CommentMessage({ comment }: { comment: Comment }) {
  const user = comment.author === "user";
  const review = comment.type === "review";
  return (
    <div className="flex gap-2.5">
      <span
        className={cn(
          "mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold",
          user
            ? "bg-ink text-canvas"
            : review
              ? "bg-brand-soft text-brand-soft-ink"
              : "bg-picked text-ink-soft",
        )}
        aria-hidden
      >
        {user ? "Y" : review ? <Eye className="size-3.5" /> : <Bot className="size-3.5" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[11.5px] font-semibold text-ink">
            {user ? "You" : review ? "Reviewer" : "Agent"}
          </span>
          <span className="text-[10.5px] text-ink-faint">{relativeTime(comment.created_at)}</span>
        </div>
        <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink-soft">
          <TextWithLinks text={comment.text} />
        </p>
      </div>
    </div>
  );
}

function ActivityRail({
  comments,
  run,
  runRecord,
  onOpenWorkflows,
}: {
  comments: Comment[];
  run?: RunStatus;
  runRecord?: AgentRunRecord | null;
  onOpenWorkflows?: () => void;
}) {
  const events = comments.filter((comment) => !isConversation(comment));
  const cost = runCost(run, runRecord);
  return (
    <div className="space-y-4 px-4 py-4">
      <section>
        <div className="flex items-center gap-1.5">
          <Activity className="size-3.5 text-ink-faint" />
          <h4 className="text-[10px] font-bold tracking-[0.08em] text-ink-faint uppercase">Run</h4>
          <span className="ml-auto text-[10.5px] text-ink-faint">{run ? run.phase : "no run"}</span>
        </div>
        <div className="mt-2 rounded-lg border border-line bg-surface p-2.5">
          <RunTrace key={run?.runId || "no-run"} run={run} />
          <p className="mt-1.5 text-[11px] text-ink-faint tabular-nums" data-run-cost="">
            Cost · {formatRunCost(cost)}
          </p>
        </div>
      </section>

      <section className="space-y-2">
        {events.length === 0 ? (
          <p className="px-1 py-6 text-center text-[12px] text-ink-faint">No activity yet.</p>
        ) : (
          events.map((comment) => {
            // The manager's proposal is a pointer, not config: the button is
            // the only action here, and it goes to the place that owns it.
            const suggestion =
              comment.author === "manager" && comment.text.startsWith("Workflow suggestion");
            return (
              <div key={comment.id}>
                <CommentPreview comment={comment} compact={false} />
                {suggestion && onOpenWorkflows && (
                  <button
                    type="button"
                    onClick={onOpenWorkflows}
                    className="mt-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-soft hover:bg-muted"
                  >
                    View in Workflows
                  </button>
                )}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}

function Fact({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <dt className="text-[12px] text-ink-soft">{label}</dt>
      <dd className="mt-1.5 text-[16px] leading-snug font-semibold text-ink">{children}</dd>
    </div>
  );
}

/**
 * The live cost wins while a run is going, because the stored row is only as
 * fresh as its last write. Once the run ends, the row is the record. This is
 * one run's own spend; the ticket-wide sum lives on its card.
 */
function runCost(
  run: RunStatus | undefined,
  runRecord: AgentRunRecord | null | undefined,
): number | null {
  if (run?.tokens) return run.tokens.cost ?? null;
  return runRecord?.cost ?? null;
}

function relativeTime(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86_400)}d ago`;
}
