import { useCallback, useEffect, useState } from "react";

/** The value persisted across reloads and restarts. Mirrored in index.html. */
export const THEME_KEY = "zelio.theme";

export type Theme = "light" | "dark";

/**
 * Only the two values the switch can produce are valid. Everything else — a
 * typo, an old version, a hand-edited key — means "no preference", which is
 * light. A broken preference must not break the board.
 */
export function parseTheme(value: unknown): Theme {
  return value === "dark" ? "dark" : "light";
}

/**
 * Read the saved choice. Access is wrapped because a browser can block storage
 * entirely; in that case the session still works, it just starts light.
 */
export function readStoredTheme(): Theme {
  if (typeof window === "undefined") return "light";
  try {
    return parseTheme(window.localStorage.getItem(THEME_KEY));
  } catch {
    return "light";
  }
}

/**
 * Write theme to <html>. This is what every surface reads from: the inline
 * bootstrap in index.html does the same thing before the first paint, and this
 * keeps React's state and the document in step afterwards.
 */
export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  // The bootstrap pins the dark background inline so even the dev server's
  // JS-injected CSS cannot flash white. Once React is running, CSS owns it.
  root.style.backgroundColor = "";
}

export function storeTheme(theme: Theme): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage is a convenience, not a requirement. The toggle still works for
    // this session because the state below is already updated.
  }
}

/**
 * The theme, its setter, and a toggle. State is the source of truth while the
 * app is open; storage only seeds it on load and records changes for the next.
 */
export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(readStoredTheme);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // Keep a second tab pointed at the same board in step with this one.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_KEY) return;
      setThemeState(parseTheme(event.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    storeTheme(next);
    applyTheme(next);
  }, []);

  const toggle = useCallback(() => {
    setThemeState((current) => {
      const next: Theme = current === "dark" ? "light" : "dark";
      storeTheme(next);
      applyTheme(next);
      return next;
    });
  }, []);

  return { theme, setTheme, toggle } as const;
}
