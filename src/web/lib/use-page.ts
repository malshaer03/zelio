import { useCallback, useEffect, useState } from "react";

import { isPage, type Page } from "./pages";

const DEFAULT_PAGE: Page = "board";

/** `#/board`, `#/settings`, or nothing at all. Unknown hashes fall back to the board. */
function pageFromHash(): Page {
  const raw = window.location.hash.replace(/^#\/?/, "");
  return isPage(raw) ? raw : DEFAULT_PAGE;
}

/** `#/ticket/<id>` names one ticket; any other hash names none. */
function ticketFromHash(): string | null {
  const match = /^#\/ticket\/([^/]+)$/.exec(window.location.hash);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

/**
 * The ticket a `#/ticket/<id>` link asks for, or null. It follows hashchange
 * like the page does, so a second link switches the panel without a reload.
 */
export function useTicketRoute(): string | null {
  const [ticketId, setTicketId] = useState<string | null>(ticketFromHash);

  useEffect(() => {
    const sync = () => setTicketId(ticketFromHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  return ticketId;
}

/**
 * Hash routing keeps the board linkable without a router dependency: refresh,
 * back, and a pasted URL all land on the same page.
 */
export function usePage() {
  const [page, setPage] = useState<Page>(pageFromHash);

  useEffect(() => {
    const sync = () => setPage(pageFromHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const navigate = useCallback((next: Page) => {
    setPage(next);
    const hash = `#/${next}`;
    if (window.location.hash !== hash) window.location.hash = hash;
  }, []);

  return [page, navigate] as const;
}
