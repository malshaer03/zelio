import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, CornerDownLeft, Search } from "lucide-react";

import type { Ticket } from "../lib/api";
import { cn } from "../lib/utils";
import { columnForState } from "./columns";

/**
 * The palette's only rule: a query narrows the list by title and id. The goal,
 * the comments and the diff are not searched — a hit has to be something the
 * row can show.
 */
export function filterTickets(tickets: readonly Ticket[], query: string): Ticket[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...tickets];
  return tickets.filter(
    (ticket) =>
      ticket.title.toLowerCase().includes(needle) || ticket.id.toLowerCase().includes(needle),
  );
}

/**
 * ⌘K is a way to reach a ticket, not a second board filter: picking a row
 * opens the same drawer a card does and leaves the columns alone.
 */
export function SearchPalette({
  tickets,
  archived,
  onOpen,
  onClose,
}: {
  tickets: Ticket[];
  /** Off-board tickets: reachable here, never a card in a column. */
  archived: Ticket[];
  onOpen: (ticketId: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  // The highlighted row belongs to the query it was chosen under. A new query
  // starts at the first row rather than keeping a stale index.
  const [picked, setPicked] = useState({ query: "", index: 0 });
  const input = useRef<HTMLInputElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const activeRow = useRef<HTMLDivElement>(null);

  const searchable = useMemo(() => [...tickets, ...archived], [tickets, archived]);
  const results = useMemo(() => filterTickets(searchable, query), [searchable, query]);
  const active =
    picked.query === query ? Math.min(picked.index, Math.max(results.length - 1, 0)) : 0;
  const highlighted = results.length > 0 ? results[active] : null;

  // The keystroke after ⌘K belongs in this input, and closing gives focus back
  // to wherever the person was before the palette opened.
  useEffect(() => {
    const previous = document.activeElement;
    restore.current = previous instanceof HTMLElement ? previous : null;
    input.current?.focus();
    return () => {
      const target = restore.current;
      if (target && target.isConnected) target.focus();
    };
  }, []);

  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted?.id]);

  const choose = (ticket: Ticket) => {
    onOpen(ticket.id);
    onClose();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      if (results.length === 0) return;
      const next =
        event.key === "ArrowDown"
          ? Math.min(active + 1, results.length - 1)
          : Math.max(active - 1, 0);
      setPicked({ query, index: next });
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      // A query that matches nothing has no row to open, stale or otherwise.
      if (highlighted) choose(highlighted);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-[rgb(16_18_25/0.28)] px-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-4 sm:pt-[14vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search tickets"
        onKeyDown={onKeyDown}
        className="flex max-h-[calc(100dvh-1.5rem)] w-[min(600px,100%)] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_24px_60px_-20px_rgb(16_18_25_/_0.35)] sm:max-h-none"
      >
        <div className="flex items-center gap-3 px-4 pt-4 pb-3">
          <Search className="size-5 shrink-0 text-ink-faint" strokeWidth={2} />
          <input
            ref={input}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPicked({ query: event.target.value, index: 0 });
            }}
            placeholder="Search tickets..."
            aria-label="Search tickets"
            role="combobox"
            aria-expanded
            aria-controls="search-palette-list"
            aria-activedescendant={highlighted ? `search-option-${highlighted.id}` : undefined}
            autoComplete="off"
            spellCheck={false}
            className="h-10 w-full bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-faint"
          />
        </div>

        <div className="border-t border-line">
          <p className="px-4 pt-3 pb-1.5 text-[11.5px] font-medium text-ink-faint">Tickets</p>
          <div
            id="search-palette-list"
            role="listbox"
            aria-label="Tickets"
            className="max-h-[min(55vh,420px)] overflow-y-auto px-2 pb-2"
          >
            {searchable.length === 0 ? (
              <p className="px-3 py-6 text-center text-[13px] text-ink-faint">No tickets yet</p>
            ) : results.length === 0 ? (
              <p className="px-3 py-6 text-center text-[13px] text-ink-faint">No tickets match</p>
            ) : (
              results.map((ticket, index) => {
                const column = columnForState(ticket.state);
                const archivedTicket = ticket.archived_at != null;
                const selected = index === active;
                return (
                  <div
                    key={ticket.id}
                    ref={selected ? activeRow : undefined}
                    id={`search-option-${ticket.id}`}
                    role="option"
                    aria-selected={selected}
                    data-column={column?.id}
                    onClick={() => choose(ticket)}
                    onMouseMove={() => {
                      if (!selected) setPicked({ query, index });
                    }}
                    className={cn(
                      "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5",
                      selected ? "bg-picked" : "hover:bg-muted",
                    )}
                  >
                    <ArrowRight className="size-4 shrink-0 text-ink-faint" strokeWidth={1.8} />
                    <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">
                      {ticket.title}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-ink-soft">
                      <span aria-hidden className="size-1.5 rounded-full bg-[var(--accent)]" />
                      {archivedTicket ? "Archived" : (column?.label ?? ticket.state)}
                    </span>
                    <span className="shrink-0 font-mono text-[11.5px] text-ink-faint">
                      {ticket.id}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-[12px] text-ink-faint">
          <kbd className="grid size-5 place-items-center rounded border border-line bg-canvas text-[11px] text-ink-soft">
            <CornerDownLeft className="size-3" strokeWidth={2} />
          </kbd>
          Open ticket
        </div>
      </div>
    </div>,
    document.body,
  );
}
