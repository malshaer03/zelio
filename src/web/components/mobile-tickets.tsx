import { useMemo, useState } from "react";
import { Search } from "lucide-react";

import type { AgentProfile, AgentRunRecord, RunStatus, Ticket } from "../lib/api";
import { COLUMNS, type ColumnConfig } from "./columns";
import { TicketCard } from "./ticket-card";

/** A touch-friendly list of the same live tickets shown on the desktop board. */
export function MobileTickets({
  tickets,
  profiles,
  runs,
  records,
  costs,
  onSelect,
  onSearch,
}: {
  tickets: Ticket[];
  profiles: AgentProfile[];
  runs: Record<string, RunStatus>;
  records: Record<string, AgentRunRecord | null>;
  costs: Record<string, number>;
  onSelect: (id: string) => void;
  onSearch: () => void;
}) {
  const [filter, setFilter] = useState<ReadonlySet<ColumnConfig["id"]>>(() => new Set());
  const [sort, setSort] = useState("updated");
  const visible = useMemo(() => {
    const states = new Set(
      COLUMNS.filter((column) => filter.has(column.id)).flatMap((column) => column.states),
    );
    return tickets
      .filter((ticket) => filter.size === 0 || states.has(ticket.state))
      .toSorted((a, b) =>
        sort === "title"
          ? a.title.localeCompare(b.title)
          : Date.parse(b.updated_at) - Date.parse(a.updated_at),
      );
  }, [tickets, filter, sort]);

  function toggleStatus(id: ColumnConfig["id"]) {
    setFilter((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-6 md:hidden" aria-label="Tickets">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Tickets</h1>
        <button
          type="button"
          onClick={onSearch}
          aria-label="Search tickets"
          className="grid size-10 place-items-center rounded-full border border-line bg-surface text-ink-soft"
        >
          <Search className="size-5" />
        </button>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <div role="group" aria-label="Filter tickets" className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={filter.size === 0}
            onClick={() => setFilter(new Set())}
            className={`rounded-lg border px-3 py-2 text-[13px] ${
              filter.size === 0
                ? "border-ink bg-ink text-surface"
                : "border-line bg-surface text-ink"
            }`}
          >
            All tickets
          </button>
          {COLUMNS.map((column) => {
            const selected = filter.has(column.id);
            return (
              <button
                key={column.id}
                type="button"
                aria-pressed={selected}
                onClick={() => toggleStatus(column.id)}
                className={`rounded-lg border px-3 py-2 text-[13px] ${
                  selected ? "border-ink bg-ink text-surface" : "border-line bg-surface text-ink"
                }`}
              >
                {column.label}
              </button>
            );
          })}
        </div>
        <label className="sr-only" htmlFor="mobile-ticket-sort">
          Sort tickets
        </label>
        <select
          id="mobile-ticket-sort"
          value={sort}
          onChange={(event) => setSort(event.target.value)}
          className="rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink"
        >
          <option value="updated">Updated</option>
          <option value="title">Title</option>
        </select>
      </div>
      <div className="mt-4 flex flex-col gap-3">
        {visible.map((ticket) => (
          <TicketCard
            key={ticket.id}
            ticket={ticket}
            run={runs[ticket.id]}
            runRecord={records[ticket.id]}
            runCost={costs[ticket.id]}
            agentProfile={profiles.find((profile) => profile.name === ticket.profile)}
            onOpen={() => onSelect(ticket.id)}
            statusEdge
          />
        ))}
        {visible.length === 0 && (
          <p className="py-6 text-center text-sm text-ink-faint">No tickets found.</p>
        )}
      </div>
    </main>
  );
}
