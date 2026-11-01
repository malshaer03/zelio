import { Plus } from "lucide-react";

import type { Comment, RunStatus, Ticket } from "../lib/api";
import { cn } from "../lib/utils";
import { TicketCard } from "./ticket-card";
import type { ColumnConfig } from "./columns";

export function Column({
  column,
  tickets,
  runStatuses,
  comments,
  onSelect,
}: {
  column: ColumnConfig;
  tickets: Ticket[];
  runStatuses: Record<string, RunStatus>;
  comments: Record<string, Comment[]>;
  onSelect: (ticketId: string) => void;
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
        <button
          type="button"
          disabled
          title="Adding tasks arrives with the orchestrator (M2)"
          className="ml-auto grid size-7 place-items-center rounded-md text-ink-faint/70 transition-colors hover:bg-white/70 hover:text-ink-soft disabled:cursor-not-allowed"
        >
          <Plus className="size-4" />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 pb-2.5">
        {tickets.map((ticket) => (
          <TicketCard
            key={ticket.id}
            ticket={ticket}
            run={runStatuses[ticket.id]}
            comments={comments[ticket.id]}
            onOpen={() => onSelect(ticket.id)}
          />
        ))}

        {tickets.length === 0 && (
          <p className={cn("px-2 py-6 text-[13px] leading-relaxed text-ink-faint")}>
            {column.empty}
          </p>
        )}
      </div>
    </section>
  );
}
