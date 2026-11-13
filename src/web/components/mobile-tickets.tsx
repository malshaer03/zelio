import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";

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
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRoot = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!filterOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!filterRoot.current?.contains(event.target as Node)) setFilterOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFilterOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [filterOpen]);

  const filterSummary =
    filter.size === 0
      ? "All tickets"
      : COLUMNS.filter((column) => filter.has(column.id))
          .map((column) => column.label)
          .join(", ");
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
        <div ref={filterRoot} className="relative">
          <button
            type="button"
            onClick={() => setFilterOpen((current) => !current)}
            aria-label="Filter tickets"
            aria-haspopup="menu"
            aria-expanded={filterOpen}
            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[13px] ${
              filter.size === 0
                ? "border-line bg-surface text-ink"
                : "border-ink bg-ink text-surface"
            }`}
          >
            <span>Status: {filterSummary}</span>
            <ChevronDown className="size-4" aria-hidden />
          </button>
          {filterOpen && (
            <div
              role="menu"
              aria-label="Filter tickets"
              className="absolute top-full left-0 z-30 mt-1 w-56 rounded-lg border border-line bg-surface p-1 shadow-[0_12px_30px_-16px_rgb(0_0_0_/_0.35)]"
            >
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={filter.size === 0}
                onClick={() => setFilter(new Set())}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-ink hover:bg-muted"
              >
                <span className="grid size-4 place-items-center">
                  {filter.size === 0 && <Check className="size-4" aria-hidden />}
                </span>
                All tickets
              </button>
              {COLUMNS.map((column) => {
                const selected = filter.has(column.id);
                return (
                  <button
                    key={column.id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={selected}
                    onClick={() => toggleStatus(column.id)}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-ink hover:bg-muted"
                  >
                    <span className="grid size-4 place-items-center">
                      {selected && <Check className="size-4" aria-hidden />}
                    </span>
                    {column.label}
                  </button>
                );
              })}
            </div>
          )}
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
