import { Plus } from "lucide-react";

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
}: {
  column: ColumnConfig;
  tickets: Ticket[];
  runStatuses: Record<string, RunStatus>;
  comments: Record<string, Comment[]>;
  onSelect: (ticketId: string) => void;
  onNewTask: () => void;
  onMove: (ticketId: string, to: State) => void;
}) {
  const Icon = column.icon;

  return (
    <section
      data-column={column.id}
      aria-label={column.label}
      className="flex min-h-0 min-w-[360px] flex-1 flex-col"
    >
      <header className="mb-4 flex items-center gap-2.5">
        <span className="pill-tone rounded-full px-3 py-1.5 text-[11px] font-bold tracking-[0.06em] uppercase">
          {column.label}
        </span>
        <span className="text-[13px] font-semibold text-ink-faint tabular-nums">
          {tickets.length}
        </span>
        {/*
         * The same door as the top bar: one title, then the planner. There is no
         * column to choose, because a title has not decided anything yet.
         */}
        <button
          type="button"
          onClick={onNewTask}
          aria-label={`New task in ${column.label}`}
          title="New task (n)"
          className="ml-auto grid size-8 place-items-center rounded-lg text-ink-faint transition-colors hover:bg-white hover:text-ink-soft"
        >
          <Plus className="size-[18px]" strokeWidth={1.8} />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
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
          <div className="column-empty flex min-h-[280px] flex-1 flex-col items-center justify-center px-6 pb-6 text-center">
            <Icon className="size-7 text-ink-faint/70" strokeWidth={1.4} />
            <p className="mt-3 text-[13px] font-medium text-ink-faint">{column.empty}</p>
            {column.id === "todo" && (
              <button
                type="button"
                onClick={onNewTask}
                className="mt-1.5 text-[12.5px] font-medium text-ink-soft underline decoration-line-strong underline-offset-2 hover:text-ink"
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
