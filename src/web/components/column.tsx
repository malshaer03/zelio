import { useEffect, useRef, useState } from "react";
import { Archive, Bot, MoreHorizontal, NotebookPen, Plus } from "lucide-react";

import type { AgentRunRecord, Comment, RunStatus, StageWorkflow, State } from "../lib/api";
import { hasWorkflow } from "../../run/workflow.js";
import { MOVE_IN_MS, MOVE_OUT_MS, type BoardCard } from "../lib/move-motion";
import { cn } from "../lib/utils";
import { TicketCard } from "./ticket-card";
import type { ColumnConfig } from "./columns";
import { DraftDot } from "./draft-dot";

/**
 * The column's one settings menu. It holds the workflow and the agent that
 * runs it, or the one bulk action Complete owns.
 */
function ColumnMenu({
  label,
  custom,
  onEditWorkflow,
  onArchive,
  onEditAgent,
}: {
  label: string;
  custom: boolean;
  onEditWorkflow?: () => void;
  onArchive?: () => void;
  onEditAgent?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label={`${label} options`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={
          onEditWorkflow
            ? custom
              ? "Edit this column's workflow"
              : "Set up this column's workflow"
            : "Archive this column's cards"
        }
        className={cn(
          "relative grid size-7 place-items-center rounded-md transition-colors hover:bg-surface/70 hover:text-ink-soft",
          custom ? "accent-text" : "text-ink-faint/70",
        )}
      >
        <MoreHorizontal className="size-4" />
        {custom && (
          <span className="absolute top-1 right-1 size-1.5 rounded-full bg-current" aria-hidden />
        )}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={`${label} options`}
          className="absolute top-full right-0 z-30 mt-1 w-48 rounded-lg border border-line bg-surface p-1 shadow-[0_12px_30px_-16px_rgb(0_0_0_/_0.35)]"
        >
          {onEditWorkflow && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onEditWorkflow();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-ink-soft hover:bg-muted hover:text-ink"
            >
              <NotebookPen className="size-4 text-ink-faint" strokeWidth={1.8} />
              Edit workflow
            </button>
          )}
          {onArchive && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onArchive();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-ink-soft hover:bg-muted hover:text-ink"
            >
              <Archive className="size-4 text-ink-faint" strokeWidth={1.8} />
              Archive completed
            </button>
          )}
          {onEditAgent && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onEditAgent();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-ink-soft hover:bg-muted hover:text-ink"
            >
              <Bot className="size-4 text-ink-faint" strokeWidth={1.8} />
              Edit agents
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function Column({
  column,
  cards,
  incoming = 0,
  runStatuses,
  runRecords,
  runCosts,
  profiles,
  onSelect,
  onNewTask,
  draftWaiting = false,
  onMove,
  workflow,
  onEditWorkflow,
  onArchive,
  onEditAgent,
}: {
  column: ColumnConfig;
  cards: BoardCard[];
  /** Cards still shrinking in another column on their way here. */
  incoming?: number;
  runStatuses: Record<string, RunStatus>;
  /** Stored run facts supply the card's last completed run status. */
  runRecords?: Record<string, AgentRunRecord | null>;
  /** Aggregate spend per ticket, displayed in the card footer when reported. */
  runCosts?: Record<string, number>;
  profiles?: import("../lib/api").AgentProfile[];
  /** The board's typed timelines. */
  comments: Record<string, Comment[]>;
  onSelect: (ticketId: string) => void;
  onNewTask: () => void;
  /** A hidden new-task dialog is waiting behind the Todo column's button. */
  draftWaiting?: boolean;
  onMove: (ticketId: string, to: State) => void;
  /** The saved instructions for this column, when it can carry any. */
  workflow?: StageWorkflow;
  onEditWorkflow?: () => void;
  /** Present only on Complete: it takes every done card off the board. */
  onArchive?: () => void;
  /** Present only on the column that starts runs: it opens that agent's editor. */
  onEditAgent?: () => void;
}) {
  // A card on its way in is coming; the column is not empty for those 160ms.
  const empty = cards.length === 0 && incoming === 0;

  return (
    <section
      data-column={column.id}
      aria-label={column.label}
      className="column-shell flex min-w-[400px] flex-1 flex-col self-start p-3"
    >
      <header className="flex min-h-9 items-center gap-2.5 px-2 pt-1 pb-1">
        <span className="flex items-center gap-2.5 font-mono text-[12px] font-medium tracking-[0.08em] text-ink-soft uppercase">
          <span
            className="accent-bg size-[7px] shrink-0 rounded-full shadow-[0_0_10px_var(--accent)]"
            aria-hidden="true"
          />
          {column.label}
        </span>
        {cards.length > 0 && (
          <span data-column-count className="font-mono text-[12px] text-ink-faint tabular-nums">
            {cards.length}
          </span>
        )}
        {((column.workflow && onEditWorkflow) || onArchive) && (
          <div className="ml-auto">
            <ColumnMenu
              label={column.label}
              custom={workflow ? hasWorkflow(workflow) : false}
              onEditWorkflow={onEditWorkflow}
              onArchive={onArchive}
              onEditAgent={onEditAgent}
            />
          </div>
        )}
      </header>

      <div className="mt-2 flex flex-col gap-3">
        {cards.map(({ ticket, motion }) => (
          <div
            key={ticket.id}
            data-move={motion?.phase}
            // The outgoing ghost is the card that already left; it must not be
            // read twice or clicked while it shrinks.
            aria-hidden={motion?.phase === "out" ? true : undefined}
            inert={motion?.phase === "out" ? true : undefined}
            className={cn(
              motion?.phase === "out" && "card-move-out",
              motion?.phase === "in" && "card-move-in",
            )}
            style={
              motion
                ? {
                    animationDuration: `${motion.phase === "out" ? MOVE_OUT_MS : MOVE_IN_MS}ms`,
                  }
                : undefined
            }
          >
            <TicketCard
              ticket={ticket}
              run={runStatuses[ticket.id]}
              runRecord={runRecords?.[ticket.id]}
              runCost={runCosts?.[ticket.id]}
              agentProfile={profiles?.find((profile) => profile.name === ticket.profile)}
              onOpen={() => onSelect(ticket.id)}
              onMove={(to) => onMove(ticket.id, to)}
            />
          </div>
        ))}

        {empty && (
          <div className="px-2 pt-1 pb-2">
            <p className="text-[12.5px] leading-relaxed text-ink-faint">{column.empty}</p>
            {column.id === "todo" && (
              <button
                type="button"
                onClick={onNewTask}
                className="mt-2 flex items-center gap-1.5 text-[13px] font-medium text-ink-soft hover:text-ink"
              >
                <Plus className="size-4" strokeWidth={2} />
                Write one down
                {draftWaiting && <DraftDot />}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
