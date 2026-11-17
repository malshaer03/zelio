import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Circle,
  Ellipsis,
  Bot,
  Brain,
  CheckCircle2,
  Clock,
  Coins,
  ExternalLink,
  GitPullRequest,
  Eye,
  FileCode2,
  FileText,
  GitBranch,
  MessageSquare,
  Sparkles,
  SquareTerminal,
  Trash2,
  X,
} from "lucide-react";

import { pullRequestUrlIn } from "../../run/pull-request.js";
import type { StageWorkflow } from "../../run/workflow.js";
import type {
  AgentProfile,
  AgentRunRecord,
  Comment,
  DiffFile,
  DiffSummary,
  HandoffResult,
  MergeOptions,
  MergeMethod,
  PullRequestCheck,
  RunStatus,
  Ticket,
  TicketWorktree,
} from "../lib/api";
import { cn, formatRunCost } from "../lib/utils";
import { CommentComposer } from "./comment-composer";
import { HarnessIcon } from "./harness-icon";
import { TicketRepoChip } from "./repo-chip";
import { Markdown } from "./markdown";
import { columnForState } from "./columns";
import { RunTrace } from "./run-activity";
import { toast } from "./ui/toast";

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
    label: "Agent report",
    Icon: MessageSquare,
    className: "border-line bg-surface text-ink",
    icon: "text-ink-faint",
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
      {ticket.plan && (
        <Field label="Planner handoff">
          <FieldText text={ticket.plan} />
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
      {(ticket.verify ?? []).length > 0 && (
        <Field label="Verify">
          <div className="space-y-0.5 text-[12px] leading-relaxed" data-field-text="">
            {(ticket.verify ?? []).map((check) => (
              <p key={`${check.label}\n${check.command}`} className="break-words">
                {check.label} <code className="font-mono text-[11.5px]">{check.command}</code>
              </p>
            ))}
          </div>
        </Field>
      )}
    </div>
  );
}

const isConversation = (comment: Comment) => comment.type !== "system";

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
  diffLoading?: boolean;
  /** The In Progress instructions, used when this ticket has no run snapshot. */
  workflow?: StageWorkflow;
  onClose: () => void;
  /** Agents a comment can mention; omitted in tests that do not render the composer. */
  profiles?: AgentProfile[];
  /** Setup default inherited by profiles without their own harness. */
  /** Posting a comment is a server round-trip, so the composer can show it. */
  onComment?: (text: string) => Promise<Comment>;
  /** Deleting is the one destructive write this panel can make. */
  onDelete?: () => Promise<void>;
  /** Takes the ticket into the person's own agent; absent on a phone. */
  onHandOff?: () => Promise<HandoffResult>;
  /** Reads the checkout's `cd` command for the clipboard; absent on a phone. */
  onWorktree?: () => Promise<TicketWorktree>;
  /** False while the Mac is offline; the move row and delete are disabled. */
  canWrite?: boolean;
  /** False on a phone: the tunnel allowlist does not include ticket deletion. */
  canDelete?: boolean;
  /** Merge is a local-only action; the server repeats this permission check. */
  canMerge?: boolean;
  onLoadMergeOptions?: () => Promise<MergeOptions>;
  onMerge?: (method: MergeMethod, headSha: string) => Promise<void>;
  /** Reads GitHub's checks on the recorded pull request; absent where the board cannot read them. */
  onLoadChecks?: () => Promise<PullRequestCheck[]>;
  /** Starts one run that fixes one failing check; absent where the board cannot start runs. */
  onFixCheck?: (name: string) => Promise<void>;
  mergeRefreshKey?: number;
  /** Tests can open the actions popover initially. */
  initialActionsOpen?: boolean;
  /** Filing a GitHub issue is local-only; the server repeats the capability check. */
  canCreateIssue?: boolean;
  /** Files the issue for one manager comment; rejects with the server's message. */
  onCreateIssue?: (commentId: string, issue: IssueDraft) => Promise<unknown>;
  /** Opens Edit agents, offered when a run was refused for a model its harness lacks. */
  onEditAgents?: () => void;
}

/**
 * A near-full-screen ticket document with inline conversation and a separate
 * diff view. Properties are facts, not another navigation rail.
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
  diffLoading = false,
  profiles = [],
  onComment,
  onDelete,
  onHandOff,
  onWorktree,
  canWrite = true,
  canDelete = true,
  canMerge = false,
  onLoadMergeOptions,
  onMerge,
  mergeRefreshKey,
  onLoadChecks,
  onFixCheck,
  onClose,
  initialActionsOpen = false,
  canCreateIssue = false,
  onCreateIssue,
  onEditAgents,
}: TicketPanelProps) {
  const [diffOpen, setDiffOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(initialActionsOpen);
  const column = columnForState(ticket.state);
  const canShowMerge =
    ticket.state === "review" && canMerge && Boolean(onLoadMergeOptions && onMerge);
  return (
    <div
      data-ticket-panel={ticket.id}
      data-column={column?.id}
      data-state={ticket.state}
      aria-labelledby="ticket-panel-title"
      className="flex min-h-0 flex-1 flex-col bg-surface"
    >
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b border-line/60 px-4 py-2 sm:h-14 sm:flex-nowrap sm:px-6 sm:py-0">
        <button
          type="button"
          onClick={diffOpen ? () => setDiffOpen(false) : onClose}
          aria-label={diffOpen ? "Back to ticket" : "Back to board"}
          className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-soft hover:bg-muted"
        >
          <ArrowLeft className="size-4" />
        </button>
        <span className="text-[13px] font-medium text-ink-soft">Agent tickets</span>
        <span className="text-ink-faint">/</span>
        <span className="truncate font-mono text-[12px] text-ink-soft">{ticket.id}</span>
        <TicketRepoChip ticket={ticket} />
        {canShowMerge && onLoadMergeOptions && onMerge && (
          <MergeControl
            key={ticket.id}
            ticketId={ticket.id}
            busy={run?.phase === "running"}
            refreshKey={mergeRefreshKey}
            loadOptions={onLoadMergeOptions}
            onMerge={onMerge}
          />
        )}
        <div className={cn("relative ml-auto", canShowMerge && "sm:ml-0")}>
          <button
            type="button"
            aria-label="Ticket actions"
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            onClick={() => setMenuOpen(!menuOpen)}
            className="grid size-9 place-items-center rounded-lg text-ink-soft hover:bg-muted"
          >
            <Ellipsis className="size-5" />
          </button>
          {menuOpen && (
            <div
              role="dialog"
              aria-label="Ticket actions"
              className="absolute top-full right-0 z-20 mt-1 w-72 rounded-xl border border-line bg-surface p-4 shadow-xl"
            >
              <button
                type="button"
                aria-label="Close ticket actions"
                onClick={() => setMenuOpen(false)}
                className="mb-3 text-[12px] text-ink-faint hover:text-ink"
              >
                Close
              </button>
              <HandOffSection ticket={ticket} onHandOff={onHandOff} canWrite={canWrite} />
              <WorktreeSection onWorktree={onWorktree} />
              <DangerZone
                ticketId={ticket.id}
                onDelete={onDelete}
                canWrite={canWrite}
                canDelete={canDelete}
              />
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close ticket panel"
          className="grid size-8 place-items-center rounded-lg text-ink-faint hover:bg-muted"
        >
          <X className="size-4" />
        </button>
      </header>
      {diffOpen && diff ? (
        <div className="min-h-0 flex-1">
          <h1 id="ticket-panel-title" className="sr-only">
            {ticket.title}
          </h1>
          <DiffView diff={diff} />
        </div>
      ) : (
        <main className="min-h-0 flex-1 overflow-y-auto">
          <Overview
            ticket={ticket}
            comments={comments}
            run={run}
            runRecord={runRecord}
            diff={diff}
            diffLoading={diffLoading}
            profiles={profiles}
            onComment={onComment}
            onOpenDiff={() => setDiffOpen(true)}
            onLoadChecks={onLoadChecks}
            onFixCheck={onFixCheck}
            refreshKey={mergeRefreshKey}
            onEditAgents={onEditAgents}
            canCreateIssue={canCreateIssue}
            onCreateIssue={onCreateIssue}
          />
        </main>
      )}
    </div>
  );
}

function Overview({
  ticket,
  comments,
  run,
  runRecord,
  diff,
  diffLoading,
  profiles,
  onComment,
  onOpenDiff,
  canCreateIssue,
  onCreateIssue,
  onLoadChecks,
  onFixCheck,
  refreshKey,
  onEditAgents,
}: {
  ticket: Ticket;
  comments: Comment[];
  run?: RunStatus;
  runRecord?: AgentRunRecord | null;
  diff?: DiffSummary | null;
  diffLoading: boolean;
  profiles: AgentProfile[];
  onComment?: (text: string) => Promise<Comment>;
  onOpenDiff: () => void;
  canCreateIssue?: boolean;
  onCreateIssue?: (commentId: string, issue: IssueDraft) => Promise<unknown>;
  onLoadChecks?: () => Promise<PullRequestCheck[]>;
  onFixCheck?: (name: string) => Promise<void>;
  refreshKey?: number;
  onEditAgents?: () => void;
}) {
  const prUrl = pullRequestUrl(ticket, comments);
  const prNumber = prUrl?.match(/\/pull\/(\d+)/)?.[1];
  const assignedProfile = profiles.find((profile) => profile.name === ticket.profile);
  const runHarness = runRecord?.harness?.trim() || "";
  const runModel = runRecord?.model?.trim() || "";
  const effort = ticket.thinking ?? assignedProfile?.thinking;
  const column = columnForState(ticket.state);
  const cost = runCost(run, runRecord);
  const status = (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium capitalize",
        ticket.state === "done"
          ? "bg-success-soft text-success-ink"
          : ticket.state === "blocked"
            ? "bg-danger-soft text-danger-ink"
            : "bg-brand-soft text-brand-soft-ink",
      )}
    >
      {column && <column.icon className="size-3.5" />}
      {ticket.state.replaceAll("_", " ")}
    </span>
  );
  const chip =
    "inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[12px] font-medium text-ink-soft";
  return (
    <div className="mx-auto flex w-full max-w-[1400px] flex-col items-stretch gap-8 px-4 py-6 sm:px-8 lg:flex-row lg:items-start lg:py-8">
      <div className="contents lg:order-1 lg:flex lg:min-w-0 lg:flex-[2.1] lg:flex-col">
        <div className="order-1 min-w-0 lg:order-none">
          <div className="mb-4 flex items-center gap-2 text-[12px] font-medium text-ink-faint">
            <Sparkles className="size-5 text-brand-soft-ink" />
            {ticket.id}
          </div>
          <h1
            id="ticket-panel-title"
            className="text-[24px] leading-tight font-semibold tracking-tight text-ink sm:text-[28px]"
          >
            {ticket.title}
          </h1>
          {ticket.goal && (
            <p className="mt-2 line-clamp-2 text-[14px] leading-relaxed text-ink-soft">
              {ticket.goal.replace(/[*#`]/g, "")}
            </p>
          )}
          {ticket.state === "blocked" && ticket.blocker_action === "edit_agents" && (
            <section
              data-ticket-model-blocker=""
              className="mt-4 rounded-lg border border-danger-line bg-danger-soft px-3 py-2.5 text-danger-ink"
            >
              <p className="text-[10px] font-semibold tracking-[0.08em] uppercase">Needs you</p>
              {ticket.blocker_reason && (
                <p className="mt-1 text-[12.5px] leading-relaxed">{ticket.blocker_reason}</p>
              )}
              {ticket.blocker_unblock && (
                <p className="mt-1 text-[12px] leading-relaxed opacity-80">
                  {ticket.blocker_unblock}
                </p>
              )}
              {onEditAgents && (
                <button
                  type="button"
                  onClick={onEditAgents}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-danger-line bg-surface px-3 py-1.5 text-[12px] font-medium text-ink hover:bg-muted"
                >
                  <Bot className="size-3.5" strokeWidth={1.8} />
                  Edit agents
                </button>
              )}
            </section>
          )}
          <div className="my-5 flex flex-wrap items-center gap-2">
            {status}
            {effort && (
              <span
                className={cn(chip, "bg-warning-soft text-warning-ink")}
                data-ticket-thinking={effort}
                title={
                  ticket.thinking
                    ? "Effort chosen by the planner"
                    : "Effort from the assigned profile"
                }
              >
                <Brain className="size-3.5" />
                <span className="capitalize">{effort}</span>
              </span>
            )}
            {ticket.profile && (
              <span className={chip}>
                <Bot className="size-3.5" />@{ticket.profile}
              </span>
            )}
            {runModel && (
              <span className={chip} data-ticket-model={runModel} title="Model of the latest run">
                <Sparkles className="size-3.5 text-brand-soft-ink" />
                {runModel}
              </span>
            )}
            {runHarness && (
              <span
                className={chip}
                data-ticket-harness={runHarness}
                title="Harness of the latest run"
              >
                <HarnessIcon harness={runHarness} />
                {runHarness}
              </span>
            )}
            {prUrl && (
              <a
                href={prUrl}
                target="_blank"
                rel="noreferrer"
                className={cn(chip, "text-brand-soft-ink hover:underline")}
                aria-label={prNumber ? `Open PR #${prNumber}` : "Open pull request"}
              >
                <GitPullRequest className="size-3.5" aria-hidden="true" />
                {prNumber ? `PR #${prNumber}` : "Pull request"}
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </a>
            )}
            <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-faint">
              <Clock className="size-3.5" />
              Updated {relativeTime(ticket.updated_at)}
            </span>
          </div>
          <section aria-label="Acceptance criteria" className="border-t border-line py-7">
            <h2 className="flex items-center gap-3 text-lg font-semibold text-ink">
              <CheckCircle2 className="size-5 text-ink-soft" aria-hidden="true" />
              Acceptance criteria
            </h2>
            <AcceptanceList text={ticket.acceptance} />
          </section>
        </div>
        <section
          aria-label="Comments"
          className="order-3 min-w-0 border-t border-line pt-7 lg:order-none"
        >
          <h2 className="mb-4 flex items-center gap-3 text-lg font-semibold text-ink">
            <MessageSquare className="size-5 text-ink-soft" />
            Comments
          </h2>
          <CommentsRail comments={comments} profiles={profiles} onComment={onComment} run={run} />
        </section>
      </div>
      <aside
        aria-label="Ticket properties"
        className="order-2 min-w-0 space-y-6 border-t border-line pt-6 lg:w-0 lg:min-w-[280px] lg:flex-1 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-7"
      >
        <section aria-label="Details">
          <h2 className="mb-3 text-[14px] font-semibold text-ink">Details</h2>
          <dl>
            <Fact label="Created" icon={<Clock className="size-4" />}>
              <TicketDate iso={ticket.created_at} />
            </Fact>
            <Fact label="Updated" icon={<Clock className="size-4" />}>
              <TicketDate iso={ticket.updated_at} />
            </Fact>
            <Fact label="Cost" icon={<Coins className="size-4" />}>
              <span
                data-ticket-cost=""
                data-cost-live={run?.phase === "running" ? "true" : undefined}
              >
                {formatRunCost(cost)}
              </span>
            </Fact>
            {prUrl && (
              <Fact label="Pull request" icon={<GitPullRequest className="size-4" />}>
                <a
                  href={prUrl}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={
                    prNumber ? `Open PR #${prNumber} in details` : "Open pull request in details"
                  }
                  className="inline-flex items-center gap-1.5 rounded-md bg-brand-soft px-2.5 py-1.5 font-semibold text-brand-soft-ink hover:underline"
                >
                  {/^https?:\/\/(?:www\.)?github\.com\//i.test(prUrl) && (
                    <svg
                      className="size-4"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                      data-github-icon=""
                    >
                      <path d="M12 .75a11.25 11.25 0 0 0-3.56 21.92c.56.1.77-.24.77-.54v-2.1c-3.14.68-3.8-1.33-3.8-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.72 1.16 1.72 1.16 1 1.71 2.63 1.22 3.27.93.1-.72.39-1.22.7-1.5-2.5-.28-5.13-1.25-5.13-5.56 0-1.23.44-2.24 1.16-3.03-.12-.29-.5-1.43.11-2.98 0 0 .95-.3 3.1 1.16a10.8 10.8 0 0 1 5.64 0c2.15-1.46 3.1-1.16 3.1-1.16.61 1.55.23 2.69.11 2.98.72.79 1.16 1.8 1.16 3.03 0 4.32-2.64 5.27-5.15 5.55.4.35.76 1.03.76 2.08v3.11c0 .3.2.65.78.54A11.25 11.25 0 0 0 12 .75Z" />
                    </svg>
                  )}
                  {prNumber ? `PR #${prNumber}` : "Pull request"}
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              </Fact>
            )}
            <Fact label="Files changed" icon={<FileCode2 className="size-4" />}>
              <button
                type="button"
                onClick={onOpenDiff}
                disabled={diffLoading || !diff?.files.length}
                aria-label="View changed files"
                className="inline-flex cursor-pointer items-center gap-2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {diffLoading ? (
                  <span role="status">Loading diff…</span>
                ) : diff?.files.length ? (
                  <>
                    <span className="text-success-ink">+{diff.additions}</span>
                    <span className="text-danger-ink">−{diff.deletions}</span>
                  </>
                ) : (
                  <span>No diff yet</span>
                )}
                <ArrowRight className="size-4" />
              </button>
            </Fact>
          </dl>
        </section>
        {ticket.state === "review" && ticket.pr_url && onLoadChecks && (
          <ChecksSection loadChecks={onLoadChecks} fixCheck={onFixCheck} refreshKey={refreshKey} />
        )}
        <section aria-label="Related" className="border-t border-line pt-5">
          <h2 className="mb-3 text-[14px] font-semibold text-ink">Related</h2>
          <dl>
            <Fact label="Branch" icon={<GitBranch className="size-4" />}>
              <span className="font-mono" data-ticket-branch={ticket.branch ?? undefined}>
                {ticket.branch ?? "—"}
              </span>
            </Fact>
          </dl>
        </section>
        <TicketActivity
          comments={comments}
          run={run}
          runRecord={runRecord}
          canCreateIssue={canCreateIssue}
          onCreateIssue={onCreateIssue}
        />
      </aside>
    </div>
  );
}

type ChecksReading =
  | { status: "loading" }
  | { status: "ready"; checks: PullRequestCheck[] }
  | { status: "error"; message: string };

const CHECK_STATE: Record<
  PullRequestCheck["state"],
  { label: string; icon: typeof CheckCircle2; className: string }
> = {
  passing: { label: "Passing", icon: CheckCircle2, className: "text-success-ink" },
  failing: { label: "Failing", icon: AlertTriangle, className: "text-danger-ink" },
  pending: { label: "Pending", icon: Clock, className: "text-warning-ink" },
};

/**
 * The checks GitHub reports on the ticket's pull request, read when the panel
 * opens and again on each merge refresh. Only a failing check can be fixed, and
 * only on a click: the board never starts a fix by itself.
 */
function ChecksSection({
  loadChecks,
  fixCheck,
  refreshKey,
}: {
  loadChecks: () => Promise<PullRequestCheck[]>;
  fixCheck?: (name: string) => Promise<void>;
  refreshKey?: number;
}) {
  const [reading, setReading] = useState<ChecksReading>({ status: "loading" });
  const [fixing, setFixing] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadChecks().then(
      (checks) => {
        if (live) setReading({ status: "ready", checks });
      },
      (cause: unknown) => {
        if (live) {
          setReading({
            status: "error",
            message: cause instanceof Error ? cause.message : "Unknown error.",
          });
        }
      },
    );
    return () => {
      live = false;
    };
  }, [loadChecks, refreshKey]);

  const fix = async (name: string) => {
    if (!fixCheck) return;
    setFixing(name);
    setFixError(null);
    try {
      await fixCheck(name);
    } catch (cause) {
      setFixError(cause instanceof Error ? cause.message : "The fix could not be started.");
    } finally {
      setFixing(null);
    }
  };

  return (
    <section aria-label="Checks" data-ticket-checks="" className="border-t border-line pt-5">
      <h2 className="mb-3 text-[14px] font-semibold text-ink">Checks</h2>
      {reading.status === "loading" && (
        <p className="text-[13px] text-ink-faint">Reading checks…</p>
      )}
      {reading.status === "error" && (
        <p role="alert" className="text-[13px] text-danger-ink">
          GitHub checks could not be read. {reading.message}
        </p>
      )}
      {reading.status === "ready" && reading.checks.length === 0 && (
        <p className="text-[13px] text-ink-faint">No checks are reported on this pull request.</p>
      )}
      {reading.status === "ready" && reading.checks.length > 0 && (
        <ul className="space-y-2">
          {reading.checks.map((check) => {
            const shown = CHECK_STATE[check.state];
            const Icon = shown.icon;
            return (
              <li
                key={check.name}
                data-check-state={check.state}
                className="flex items-center gap-2 text-[13px]"
              >
                <Icon className={cn("size-4 shrink-0", shown.className)} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-ink" title={check.name}>
                  {check.name}
                </span>
                <span className={cn("shrink-0", shown.className)}>{shown.label}</span>
                {check.state === "failing" && fixCheck && (
                  <button
                    type="button"
                    aria-label={`Fix ${check.name}`}
                    disabled={fixing !== null}
                    onClick={() => void fix(check.name)}
                    className="shrink-0 rounded-md bg-brand-soft px-2 py-1 text-[12px] font-semibold text-brand-soft-ink hover:underline disabled:opacity-50"
                  >
                    {fixing === check.name ? "Starting…" : "Fix"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {fixError && (
        <p role="alert" className="mt-2 text-[13px] text-danger-ink">
          {fixError}
        </p>
      )}
    </section>
  );
}

const METHOD_LABEL: Record<MergeMethod, string> = {
  merge: "Merge commit",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};

function MergeControl({
  ticketId,
  busy,
  refreshKey,
  loadOptions,
  onMerge,
}: {
  ticketId: string;
  busy: boolean;
  refreshKey?: number;
  loadOptions: () => Promise<MergeOptions>;
  onMerge: (method: MergeMethod, headSha: string) => Promise<void>;
}) {
  const [options, setOptions] = useState<MergeOptions | null>(null);
  const [method, setMethod] = useState<MergeMethod>("squash");
  const [menuOpen, setMenuOpen] = useState(false);
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [merged, setMerged] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const refreshing = useRef(false);
  const mergingRef = useRef(false);
  // Set once any status has landed. A refresh that fails after that keeps the
  // status on screen; only a first load reports its error.
  const haveStatus = useRef(false);

  useEffect(() => {
    let active = true;
    if (merged) return;
    refreshing.current = true;
    void loadOptions()
      .then((next) => {
        if (!active) return;
        haveStatus.current = true;
        setOptions(next);
        setMethod((current) =>
          next.methods.includes(current)
            ? current
            : (next.defaultMethod ?? next.methods[0] ?? "squash"),
        );
        setError(null);
      })
      .catch((cause: unknown) => {
        if (active && !haveStatus.current) {
          setError(cause instanceof Error ? cause.message : "Could not read merge status");
        }
      })
      .finally(() => {
        refreshing.current = false;
      });
    return () => {
      active = false;
    };
  }, [loadOptions, refreshKey, ticketId, merged]);

  useEffect(() => {
    if (merged) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden" || refreshing.current || mergingRef.current) {
        return;
      }
      refreshing.current = true;
      void loadOptions()
        .then((next) => {
          haveStatus.current = true;
          setOptions(next);
          setMethod((current) =>
            next.methods.includes(current)
              ? current
              : (next.defaultMethod ?? next.methods[0] ?? "squash"),
          );
          setError(null);
        })
        .catch((cause: unknown) => {
          if (!haveStatus.current) {
            setError(cause instanceof Error ? cause.message : "Could not read merge status");
          }
        })
        .finally(() => {
          refreshing.current = false;
        });
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [loadOptions, merged]);

  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menuOpen]);

  const allowed = options?.methods ?? [];
  // Only the first status for this ticket is "loading"; later refreshes swap in place.
  const loading = !options && !error;
  const disabled =
    loading ||
    merging ||
    merged ||
    busy ||
    Boolean(error) ||
    !options?.ready ||
    !allowed.includes(method);
  const status = merged
    ? "Merged"
    : busy
      ? "A run is still using this ticket"
      : (options?.checksWarning ?? options?.reason);

  return (
    <div
      ref={menuRef}
      className="relative order-last flex w-full items-center gap-2 sm:order-none sm:ml-auto sm:w-auto sm:shrink-0"
      data-merge-control=""
    >
      <span
        role="status"
        aria-live="polite"
        className={cn(
          "min-w-0 flex-1 text-[11px] sm:max-w-52 sm:truncate",
          options?.ready && !busy && !error ? "text-success-ink" : "text-ink-faint",
        )}
        title={error ?? status ?? "Ready to merge"}
      >
        {merged
          ? "Merged"
          : loading
            ? "Checking merge status…"
            : (error ?? status ?? "Ready to merge")}
      </span>
      <div className="inline-flex overflow-hidden rounded-md bg-[#238636] text-white shadow-sm">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            if (!options?.headSha) return;
            setMerging(true);
            mergingRef.current = true;
            setError(null);
            void onMerge(method, options.headSha)
              .then(() => setMerged(true))
              .catch((cause: unknown) => {
                setError(
                  cause instanceof Error
                    ? cause.message
                    : "GitHub could not merge this pull request",
                );
              })
              .finally(() => {
                mergingRef.current = false;
                setMerging(false);
              });
          }}
          className="inline-flex h-8 items-center gap-1.5 px-2.5 text-[11px] font-semibold hover:bg-[#2ea043] disabled:cursor-not-allowed disabled:opacity-50"
          aria-label={`Merge pull request using ${METHOD_LABEL[method]}`}
          title={error ?? status ?? "Merge pull request"}
        >
          <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor" aria-hidden="true">
            <path d="M5 3a3 3 0 1 0 2.83 4H9v4H7.83A3 3 0 1 0 8 13h3a1 1 0 0 0 1-1V7h3.17a3 3 0 1 0 0-2H11a1 1 0 0 0-1 1v3H8V7a3 3 0 0 0-3-4Zm0 2a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm14 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2ZM5 11a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z" />
          </svg>
          {merging ? "Merging…" : loading ? "Checking…" : METHOD_LABEL[method]}
        </button>
        <button
          type="button"
          aria-label="Choose merge method"
          aria-expanded={menuOpen}
          disabled={loading || merging || allowed.length < 2}
          onClick={() => setMenuOpen((open) => !open)}
          className="grid h-8 w-8 place-items-center border-l border-white/25 hover:bg-[#2ea043] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span aria-hidden="true">▾</span>
        </button>
      </div>
      {menuOpen && (
        <div
          role="menu"
          aria-label="Merge method"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setMenuOpen(false);
            }
          }}
          className="absolute top-full right-0 z-30 mt-1 min-w-48 rounded-lg border border-line bg-surface p-1 text-ink shadow-xl"
        >
          {allowed.map((available) => (
            <button
              key={available}
              type="button"
              role="menuitemradio"
              aria-checked={method === available}
              onClick={() => {
                setMethod(available);
                setMenuOpen(false);
              }}
              className="block w-full rounded-md px-3 py-2 text-left text-[12px] hover:bg-muted"
            >
              {METHOD_LABEL[available]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TicketDate({ iso }: { iso: string }) {
  const date = new Date(iso);
  return (
    <time dateTime={iso} title={iso}>
      {Number.isFinite(date.getTime())
        ? date.toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })
        : "Unknown"}
    </time>
  );
}

function AcceptanceList({ text }: { text: string }) {
  const items = (text || "Nothing recorded.").split(/\r?\n/).filter((line) => line.trim());
  return (
    <ul className="mt-3 space-y-2 text-[14px] leading-relaxed text-ink-soft sm:pl-8">
      {items.map((line, index) => {
        const checked = /^\s*(?:[-*+]\s*)?\[x\]/i.test(line);
        const label = line.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s*)?/, "");
        return (
          <li key={index} className="flex items-start gap-2">
            <span className="mt-1 shrink-0">
              {checked ? (
                <CheckCircle2 className="size-4 text-success-ink" aria-label="Checked" />
              ) : (
                <Circle className="size-4 text-ink-faint" aria-label="Unchecked" />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <Markdown text={label} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function DiffView({ diff }: { diff: DiffSummary }) {
  const [selected, setSelected] = useState(diff.files[0]?.path ?? "");
  const patchPane = useRef<HTMLDivElement>(null);
  const file = diff.files.find((item) => item.path === selected) ?? diff.files[0];

  useEffect(() => {
    if (patchPane.current) patchPane.current.scrollTop = 0;
  }, [file?.path]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-6">
        <h2 className="text-[13px] font-semibold text-ink">Changes</h2>
        <span className="ml-auto text-[11.5px] tabular-nums text-ink-faint">
          <span className="text-success-ink">+{diff.additions}</span>{" "}
          <span className="text-danger-ink">−{diff.deletions}</span>
        </span>
      </div>

      <div className="flex min-h-0 flex-1">
        <nav className="w-[120px] shrink-0 overflow-y-auto border-r border-line py-2 sm:w-[250px]">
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

        <div ref={patchPane} className="min-w-0 flex-1 overflow-auto bg-surface">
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

const HARNESS_LABEL: Record<string, string> = { claude: "Claude Code", codex: "Codex" };

/**
 * Takes the ticket off the board's agent and into the person's own terminal.
 * The confirm says what stops; the answer is a command with a token that is
 * shown once, so it stays on screen until the person closes the menu.
 */
export function HandOffSection({
  ticket,
  onHandOff,
  canWrite = true,
  initialResult = null,
}: {
  ticket: Ticket;
  onHandOff?: () => Promise<HandoffResult>;
  canWrite?: boolean;
  /** Tests can start with the command on screen. */
  initialResult?: HandoffResult | null;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<HandoffResult | null>(initialResult);
  const [copied, setCopied] = useState(false);

  if (result) {
    const label = HARNESS_LABEL[result.harness] ?? result.harness;
    return (
      <section data-ticket-handoff="" aria-label="Hand off" className="mb-4">
        <h4 className="text-[10px] font-bold tracking-[0.08em] text-ink-faint uppercase">
          With your agent
        </h4>
        <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
          The board stopped its run. Paste this into a terminal to{" "}
          {result.session ? `resume the session in ${label}` : `open ${label} on the ticket`}. Your
          agent updates this card with <span className="font-mono">zelio ticket comment</span>.
        </p>
        <pre
          data-handoff-command=""
          className="mt-2 max-h-32 overflow-auto rounded-lg border border-line bg-[#fafafa] p-2 font-mono text-[10.5px] whitespace-pre-wrap break-all text-ink"
        >
          {result.command}
        </pre>
        <button
          type="button"
          data-handoff-copy=""
          onClick={() => {
            void navigator.clipboard?.writeText(result.command).then(() => setCopied(true));
          }}
          className="mt-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11.5px] font-medium text-ink hover:bg-[#f5f5f5]"
        >
          {copied ? "Copied" : "Copy command"}
        </button>
        <p className="mt-2 text-[11px] leading-snug text-ink-faint">
          The command holds this ticket's token and is shown once.
        </p>
      </section>
    );
  }

  if (ticket.state === "handed_off") {
    const label = HARNESS_LABEL[ticket.handoff?.harness ?? ""] ?? "your agent";
    return (
      <section data-ticket-handoff="" aria-label="Hand off" className="mb-4">
        <h4 className="text-[10px] font-bold tracking-[0.08em] text-ink-faint uppercase">
          With your agent
        </h4>
        <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
          This ticket is with you in {label}
          {ticket.handoff?.session ? (
            <>
              {" "}
              (session <span className="font-mono">{ticket.handoff.session}</span>)
            </>
          ) : null}
          . The board will not start an agent here; move it to In Progress to give it back.
        </p>
      </section>
    );
  }

  const open =
    ticket.state === "in_progress" || ticket.state === "blocked" || ticket.state === "review";
  if (!onHandOff || !open) return null;

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await onHandOff());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not hand off this ticket");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-ticket-handoff="" aria-label="Hand off" className="mb-4">
      <h4 className="text-[10px] font-bold tracking-[0.08em] text-ink-faint uppercase">Hand off</h4>
      <div className="mt-2 rounded-xl border border-line p-3">
        <p className="text-[12px] leading-relaxed text-ink-soft">
          {confirming
            ? "Stop the board's agent and continue this ticket in your own terminal? The worktree and its session stay as they are."
            : "Continue this ticket in your own Claude Code or Codex session instead of the board's agent."}
        </p>
        {confirming ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={busy || !canWrite}
              data-handoff-confirm=""
              className="flex items-center gap-1.5 rounded-lg bg-ink px-2.5 py-1.5 text-[11.5px] font-semibold text-white disabled:opacity-60"
            >
              <SquareTerminal className="size-3.5" strokeWidth={1.8} />
              {busy ? "Handing off…" : "Stop and hand off"}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                setError(null);
              }}
              disabled={busy}
              className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11.5px] font-medium text-ink-soft hover:bg-[#f5f5f5] hover:text-ink disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={!canWrite}
            data-handoff-ticket=""
            className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11.5px] font-semibold text-ink hover:bg-[#f5f5f5] disabled:opacity-60"
          >
            <SquareTerminal className="size-3.5" strokeWidth={1.8} />
            Hand to your agent
          </button>
        )}
        {error && (
          <p
            role="alert"
            data-handoff-error=""
            className="mt-2 text-[11.5px] leading-snug text-red-800"
          >
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

/**
 * Copies a `cd` into the ticket's checkout, so the person can test what the agent
 * built from their own terminal. It changes no state and runs nothing. A ticket
 * with no checkout on disk answers with an error line and copies nothing.
 */
function WorktreeSection({ onWorktree }: { onWorktree?: () => Promise<TicketWorktree> }) {
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!onWorktree) return null;

  const copy = async () => {
    if (copying) return;
    setCopying(true);
    setCopied(false);
    setError(null);
    try {
      const { command } = await onWorktree();
      if (!navigator.clipboard) throw new Error("This browser cannot write to the clipboard.");
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not copy the worktree command");
    } finally {
      setCopying(false);
    }
  };

  return (
    <section data-ticket-worktree="" aria-label="Worktree" className="mb-4">
      <button
        type="button"
        data-worktree-copy=""
        onClick={() => void copy()}
        disabled={copying}
        className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11.5px] font-medium text-ink hover:bg-[#f5f5f5] disabled:opacity-60"
      >
        {copied ? "Copied" : "Copy worktree command"}
      </button>
      {error && (
        <p
          role="alert"
          data-worktree-error=""
          className="mt-2 text-[11.5px] leading-snug text-red-800"
        >
          {error}
        </p>
      )}
    </section>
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

function CommentsRail({
  comments,
  profiles,
  onComment,
  run,
}: {
  comments: Comment[];
  profiles: AgentProfile[];
  onComment?: (text: string) => Promise<Comment>;
  run?: RunStatus;
}) {
  const messages = comments
    .filter(isConversation)
    .toSorted((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  return (
    <div className="space-y-5">
      {messages.length === 0 ? (
        <></>
      ) : (
        messages.map((comment) => (
          <div key={comment.id} id={`comment-${comment.id}`}>
            <CommentMessage comment={comment} />
            {run?.requestCommentId === comment.id && (
              <div className="ml-8 mt-2" data-agent-request-activity={comment.id}>
                <RunTrace key={run.runId} run={run} />
              </div>
            )}
          </div>
        ))
      )}
      {onComment && (
        <div className="pt-3">
          <CommentComposer profiles={profiles} onSubmit={onComment} />
        </div>
      )}
    </div>
  );
}

function TicketActivity({
  comments,
  run,
  runRecord,
  canCreateIssue = false,
  onCreateIssue,
}: {
  comments: Comment[];
  run?: RunStatus;
  runRecord?: AgentRunRecord | null;
  canCreateIssue?: boolean;
  onCreateIssue?: (commentId: string, issue: IssueDraft) => Promise<unknown>;
}) {
  const events = comments
    .filter((comment) => !isConversation(comment))
    .toSorted((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  return (
    <section aria-label="Activity" className="border-t border-line pt-5">
      <h2 className="mb-3 text-[14px] font-semibold text-ink">Activity</h2>
      <div className="space-y-5">
        <div data-system-activity="">
          <div className="mb-3 flex items-center gap-2 text-[12px] text-ink-soft">
            <Activity className="size-4 shrink-0" aria-hidden="true" />
            <span>Run</span>
            <span
              className={cn(
                "ml-auto rounded-full px-2.5 py-0.5 capitalize",
                (run?.phase ?? runRecord?.state) === "completed" ||
                  (run?.phase ?? runRecord?.state) === "done"
                  ? "bg-success-soft text-success-ink"
                  : "bg-muted text-ink",
              )}
            >
              {run?.phase ?? runRecord?.state ?? "Not started"}
            </span>
          </div>
          {run?.phase === "running" && run.profile === "reviewer" && (
            <p className="mb-2 text-[12px] text-brand-soft-ink">The reviewer is taking a look.</p>
          )}
          {run ? (
            <RunTrace run={run} />
          ) : runRecord?.error ? (
            <p className="text-[12px] text-danger-ink">{runRecord.error}</p>
          ) : runRecord ? (
            <p className="text-[12px] text-ink-faint">
              Run {runRecord.state}
              {runRecord.ended_at ? " · " + relativeTime(runRecord.ended_at) : ""}
            </p>
          ) : (
            <p className="text-[12px] text-ink-faint">No active run.</p>
          )}
        </div>
        {events.length === 0 ? (
          <p className="text-[12px] text-ink-faint">No activity yet.</p>
        ) : (
          events.map((comment) => (
            <div key={comment.id}>
              <CommentPreview comment={comment} compact={false} />
              <ManagerCommentActions
                comment={comment}
                canCreateIssue={canCreateIssue}
                onCreateIssue={onCreateIssue}
              />
            </div>
          ))
        )}
      </div>
    </section>
  );
}

export type IssueDraft = { title: string; body: string };

/**
 * The buttons a manager comment offers beyond its text: a fix prompt to copy
 * and an issue draft to file.
 */
function ManagerCommentActions({
  comment,
  canCreateIssue,
  onCreateIssue,
}: {
  comment: Comment;
  canCreateIssue: boolean;
  onCreateIssue?: (commentId: string, issue: IssueDraft) => Promise<unknown>;
}) {
  const actions = comment.actions;
  const fixPrompt = actions?.fixPrompt;
  const issue = actions?.issue;
  const canFile = Boolean(issue && !issue.url && canCreateIssue && onCreateIssue);

  const [promptShown, setPromptShown] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<IssueDraft>({ title: "", body: "" });
  const [filing, setFiling] = useState(false);
  const [filingError, setFilingError] = useState<string | null>(null);
  // A second click before the first answer is the same issue, not another one.
  const filingRef = useRef(false);

  if (!fixPrompt && !issue) return null;

  async function copyPrompt() {
    if (!fixPrompt) return;
    try {
      await navigator.clipboard.writeText(fixPrompt);
      toast.add({ type: "success", title: "Prompt copied" });
    } catch {
      setPromptShown(true);
      toast.add({
        type: "error",
        title: "Could not copy the prompt",
        description: "Copy it by hand from the box under the comment.",
      });
    }
  }

  function openForm() {
    if (!issue) return;
    setDraft({ title: issue.title, body: issue.body });
    setFilingError(null);
    setFormOpen(true);
  }

  async function fileIssue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onCreateIssue || filingRef.current) return;
    filingRef.current = true;
    setFiling(true);
    setFilingError(null);
    try {
      await onCreateIssue(comment.id, draft);
      setFormOpen(false);
    } catch (cause) {
      setFilingError(cause instanceof Error ? cause.message : "could not create the issue");
    } finally {
      filingRef.current = false;
      setFiling(false);
    }
  }

  const buttonClass = "text-[12px] font-medium text-brand-soft-ink hover:underline";

  return (
    <div className="mt-2 ml-8 space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {fixPrompt && (
          <button type="button" onClick={() => void copyPrompt()} className={buttonClass}>
            Copy fix prompt
          </button>
        )}
        {issue?.url ? (
          <a href={issue.url} target="_blank" rel="noreferrer noopener" className={buttonClass}>
            Issue filed
          </a>
        ) : (
          canFile &&
          !formOpen && (
            <button type="button" onClick={openForm} className={buttonClass}>
              Create GitHub issue
            </button>
          )
        )}
      </div>
      {promptShown && fixPrompt && (
        <textarea
          readOnly
          aria-label="Fix prompt"
          value={fixPrompt}
          rows={6}
          onFocus={(event) => event.currentTarget.select()}
          className="w-full rounded-lg border border-line bg-surface p-2 font-mono text-[11.5px] text-ink"
        />
      )}
      {canFile && formOpen && (
        <form
          aria-label="New GitHub issue"
          onSubmit={(event) => void fileIssue(event)}
          className="space-y-2.5 rounded-xl border border-line bg-[#fafafa] p-3"
        >
          <p className="text-[12px] leading-relaxed text-ink-soft">
            This files a public issue on malshaer03/zelio. Review it first.
          </p>
          <label className="block space-y-1">
            <span className="text-[11px] font-semibold tracking-wide text-ink-faint uppercase">
              Title
            </span>
            <input
              type="text"
              aria-label="Issue title"
              value={draft.title}
              disabled={filing}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12.5px] text-ink disabled:opacity-60"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] font-semibold tracking-wide text-ink-faint uppercase">
              Body
            </span>
            <textarea
              aria-label="Issue body"
              value={draft.body}
              rows={6}
              disabled={filing}
              onChange={(event) => setDraft({ ...draft, body: event.target.value })}
              className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12.5px] text-ink disabled:opacity-60"
            />
          </label>
          {filingError && (
            <p role="alert" className="text-[12px] text-danger-ink">
              {filingError}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={filing || !draft.title.trim()}
              className="rounded-lg bg-brand px-2.5 py-1.5 text-[11.5px] font-semibold text-white hover:opacity-90 disabled:opacity-60"
            >
              {filing ? "Creating…" : "Create issue"}
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              disabled={filing}
              className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11.5px] font-medium text-ink-soft hover:bg-[#f5f5f5] hover:text-ink disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function CommentMessage({ comment }: { comment: Comment }) {
  const user = comment.author === "user";
  const review = comment.type === "review";
  const system = !isConversation(comment);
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
        {system ? (
          <Activity className="size-3.5" />
        ) : user ? (
          "Y"
        ) : review ? (
          <Eye className="size-3.5" />
        ) : (
          <Bot className="size-3.5" />
        )}
      </span>
      <div className="min-w-0 flex-1" data-comment-type={comment.type}>
        <div className="flex items-baseline gap-2">
          <span className="text-[11.5px] font-semibold text-ink">
            {system ? "System" : user ? "You" : review ? "Reviewer" : comment.author}
          </span>
          <span className="text-[10.5px] text-ink-faint">{relativeTime(comment.created_at)}</span>
          {comment.type !== "comment" && comment.type !== "review" && comment.type !== "system" && (
            <span
              className={cn(
                "rounded px-1.5 py-0.5 text-[9.5px] font-semibold uppercase",
                META[comment.type].className,
              )}
            >
              {comment.type === "done" ? "Agent report" : comment.type}
              {comment.type === "blocker" && comment.blocker_kind === "needs_human"
                ? " · Needs you"
                : ""}
            </span>
          )}
        </div>
        {comment.reply_to && (
          <button
            type="button"
            onClick={() =>
              document
                .getElementById(`comment-${comment.reply_to}`)
                ?.scrollIntoView({ behavior: "smooth", block: "center" })
            }
            className="mt-0.5 block text-[10.5px] text-ink-faint hover:underline"
          >
            Replying to request
          </button>
        )}
        <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink-soft">
          <TextWithLinks text={comment.text} />
        </p>
      </div>
    </div>
  );
}

function Fact({
  label,
  children,
  icon,
  className,
}: {
  label: string;
  children: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-3 py-2", className)}>
      <dt className="inline-flex shrink-0 items-center gap-2 text-[12px] text-ink-soft">
        <span aria-hidden="true">{icon}</span>
        {label}
      </dt>
      <dd className="min-w-0 text-right text-[12px] leading-snug font-medium break-words text-ink">
        {children}
      </dd>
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
