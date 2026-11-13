import { useMemo, useState } from "react";
import { Search } from "lucide-react";

import type { AgentProfile, AgentRunRecord, RunStatus, Ticket } from "../lib/api";
import { COLUMNS } from "./columns";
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
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("updated");
  const visible = useMemo(() => {
    const states = COLUMNS.find((column) => column.id === filter)?.states;
    return tickets
      .filter((ticket) => !states || states.includes(ticket.state))
      .toSorted((a, b) =>
        sort === "title"
          ? a.title.localeCompare(b.title)
          : Date.parse(b.updated_at) - Date.parse(a.updated_at),
      );
  }, [tickets, filter, sort]);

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
        <label className="sr-only" htmlFor="mobile-ticket-filter">
          Filter tickets
        </label>
        <select
          id="mobile-ticket-filter"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink"
        >
          <option value="all">All tickets</option>
          {COLUMNS.map((column) => (
            <option key={column.id} value={column.id}>
              {column.label}
            </option>
          ))}
        </select>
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
