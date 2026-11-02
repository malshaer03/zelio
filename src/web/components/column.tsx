import { NotebookPen, Plus } from "lucide-react";

import type { Comment, RunStatus, State, Ticket } from "../lib/api";
import { TicketCard } from "./ticket-card";
import type { ColumnConfig } from "./columns";

export function Column({
  column,
  tickets,
  runStatuses,
  comments,
  onSelect,
  onNewTask,
  onMove,
  workflow,
  onEditWorkflow,
}: {
  column: ColumnConfig;
  tickets: Ticket[];
  runStatuses: Record<string, RunStatus>;
  comments: Record<string, Comment[]>;
  onSelect: (ticketId: string) => void;
  onNewTask: () => void;
  onMove: (ticketId: string, to: State) => void;
  /** The instructions saved for this column, if it can carry any. */
  workflow: string;
  onEditWorkflow: () => void;
}) {
  const Icon = column.icon;

  return (
    <section
      data-column={column.id}
      aria-label={column.label}
      className="column-shell flex min-h-0 min-w-[268px] flex-1 flex-col rounded-xl"
    >
      <header className="flex items-center gap-2 px-3 pt-3 pb-2">
        <span className="flex items-center gap-1.5 rounded-full accent-bg px-2.5 py-1 text-[11.5px] font-semibold tracking-wide text-white uppercase">
          <Icon className="size-3.5" strokeWidth={2.4} />
          {column.label}
        </span>
        <span className="text-[13px] font-semibold accent-text tabular-nums">{tickets.length}</span>
        <div className="ml-auto flex items-center gap-1">
          {/*
           * Only the column a run starts from carries instructions: a prompt
           * saved on Review would be a setting that quietly does nothing.
           */}
          {column.workflow && (
            <button
              type="button"
              onClick={onEditWorkflow}
              aria-label={`${column.label} workflow`}
              title={
                workflow.trim()
                  ? "Edit this column's instructions"
                  : "Add instructions for runs started here"
              }
              className={
                workflow.trim()
                  ? "grid size-7 place-items-center rounded-md accent-text hover:bg-white/70"
                  : "grid size-7 place-items-center rounded-md text-ink-faint/70 transition-colors hover:bg-white/70 hover:text-ink-soft"
              }
            >
              <NotebookPen className="size-4" />
            </button>
          )}
          {/*
           * The same door as the top bar: one title, then the planner. There is
           * no column to choose, because a title has not decided anything yet.
           */}
          <button
            type="button"
            onClick={onNewTask}
            aria-label="New task"
            title="New task (n)"
            className="grid size-7 place-items-center rounded-md text-ink-faint/70 transition-colors hover:bg-white/70 hover:text-ink-soft"
          >
            <Plus className="size-4" />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 pb-2.5">
        {tickets.map((ticket) => (
          <TicketCard
            key={ticket.id}
            ticket={ticket}
            run={runStatuses[ticket.id]}
            comments={comments[ticket.id]}
            onOpen={() => onSelect(ticket.id)}
            onMove={(to) => onMove(ticket.id, to)}
          />
        ))}

        {tickets.length === 0 && (
          <div className="px-2 py-6">
            <p className="text-[13px] leading-relaxed text-ink-faint">{column.empty}</p>
            {column.id === "todo" && (
              <button
                type="button"
                onClick={onNewTask}
                className="mt-2 text-[12.5px] font-medium text-ink-soft underline decoration-line-strong underline-offset-2 hover:text-ink"
              >
                Write one down
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
