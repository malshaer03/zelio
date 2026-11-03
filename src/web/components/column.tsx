import { Plus } from "lucide-react";

import type { Comment, RunStatus, State } from "../lib/api";
import { MOVE_IN_MS, MOVE_OUT_MS, type BoardCard } from "../lib/move-motion";
import { cn } from "../lib/utils";
import { TicketCard } from "./ticket-card";
import type { ColumnConfig } from "./columns";

export function Column({
  column,
  cards,
  incoming = 0,
  runStatuses,
  comments,
  onSelect,
  onNewTask,
  onMove,
}: {
  column: ColumnConfig;
  cards: BoardCard[];
  /** Cards still shrinking in another column on their way here. */
  incoming?: number;
  runStatuses: Record<string, RunStatus>;
  comments: Record<string, Comment[]>;
  onSelect: (ticketId: string) => void;
  onNewTask: () => void;
  onMove: (ticketId: string, to: State) => void;
}) {
  const Icon = column.icon;
  // A card on its way in is coming; the column is not empty for those 160ms.
  const empty = cards.length === 0 && incoming === 0;

  return (
    <section
      data-column={column.id}
      aria-label={column.label}
      className="column-shell flex min-w-[400px] flex-1 flex-col self-start rounded-xl p-3"
    >
      <header className="flex items-center gap-3 px-1 pt-0.5 pb-1">
        <span className="pill-tone flex items-center gap-2 rounded-lg px-3 py-1.5 text-[13px] font-bold tracking-[0.04em] uppercase">
          <Icon className="size-[18px]" strokeWidth={2} />
          {column.label}
        </span>
        {cards.length > 0 && (
          <span className="accent-text text-[15px] font-medium tabular-nums">{cards.length}</span>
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
              comments={comments[ticket.id]}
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
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
