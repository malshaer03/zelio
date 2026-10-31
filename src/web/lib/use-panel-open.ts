import { useEffect, useState } from "react";

/** Session-only: a folded sidebar is a preference for this tab, not a setting. */
const PANEL_KEY = "zelio.panel";

/**
 * Planning is what the board is for, so the panel starts open. Minimising it is
 * one click on the arrows, and the choice is remembered for the session: someone
 * who folded it away to read five columns does not want it back on the next
 * reload. Storage can be blocked outright, and then the fold is simply not
 * remembered.
 */
export function usePanelOpen() {
  const [panelOpen, setPanelOpen] = useState(() => {
    try {
      return window.sessionStorage.getItem(PANEL_KEY) !== "collapsed";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    try {
      window.sessionStorage.setItem(PANEL_KEY, panelOpen ? "open" : "collapsed");
    } catch {
      // Nothing breaks: the fold just does not survive a reload.
    }
  }, [panelOpen]);

  return [panelOpen, setPanelOpen] as const;
}
