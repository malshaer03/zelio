import { ArrowRight, Search } from "lucide-react";
import type { Ticket } from "../lib/api";
import type { Page } from "../lib/pages";
import { navFor } from "./sidebar";

export function MobileHome({
  tickets,
  onNavigate,
  onSearch,
}: {
  tickets: Ticket[];
  onNavigate: (page: Page) => void;
  onSearch: () => void;
}) {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto p-4" aria-label="Home">
      <div className="mx-auto max-w-2xl">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Home</h1>
          <button
            type="button"
            onClick={onSearch}
            aria-label="Search tickets"
            className="grid size-10 place-items-center rounded-full border border-line bg-surface text-ink-soft"
          >
            <Search className="size-5" />
          </button>
        </div>
        <p className="mt-2 text-sm text-ink-soft">Your board at a glance.</p>
        <button
          type="button"
          onClick={() => onNavigate("board")}
          className="mt-5 flex w-full items-center justify-between rounded-xl border border-line bg-surface p-4 text-left text-ink"
        >
          <span>
            <span className="block font-semibold">Tickets</span>
            <span className="mt-1 block text-sm text-ink-soft">
              {tickets.length} {tickets.length === 1 ? "ticket" : "tickets"} on your board
            </span>
          </span>
          <ArrowRight className="size-5 text-ink-faint" />
        </button>
      </div>
    </main>
  );
}

export function MobileMore({
  onNavigate,
  signedIn = false,
}: {
  onNavigate: (page: Page) => void;
  signedIn?: boolean;
}) {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto p-4" aria-label="More">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">More</h1>
        <div className="mt-5 overflow-hidden rounded-xl border border-line bg-surface">
          {navFor(signedIn)
            .filter((item) => item.id !== "board")
            .map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => onNavigate(id)}
                className="flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left text-sm font-medium text-ink last:border-b-0 hover:bg-muted"
              >
                <Icon className="size-5 text-ink-soft" />
                <span className="flex-1">{label}</span>
                <ArrowRight className="size-4 text-ink-faint" />
              </button>
            ))}
        </div>
      </div>
    </main>
  );
}
