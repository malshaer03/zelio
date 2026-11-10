import { useCallback, useEffect, useState } from "react";

import { isPage, type Page } from "./pages";

const DEFAULT_PAGE: Page = "board";

/** `#/board`, `#/settings`, or nothing at all. Unknown hashes fall back to the board. */
function pageFromHash(): Page {
  const raw = window.location.hash.replace(/^#\/?/, "").split("?", 1)[0] ?? "";
  return isPage(raw) ? raw : DEFAULT_PAGE;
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
