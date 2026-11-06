import { useCallback, useEffect, useState } from "react";

/** The one key the board reads before its first paint. */
export const THEME_STORAGE_KEY = "zelio.theme";

export type Theme = "light" | "dark";

type ThemeStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): ThemeStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // A locked-down browser can throw on the property itself.
    return null;
  }
}

/** Anything that is not the literal "dark" is the light palette, not a crash. */
export function parseTheme(value: unknown): Theme {
  return value === "dark" ? "dark" : "light";
}

/** A missing, unreadable, or garbage value answers "light". */
export function readTheme(storage: ThemeStorage | null = browserStorage()): Theme {
  try {
    return parseTheme(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return "light";
  }
}

/**
 * The html element is the theme's one switch: the CSS variables hang off it,
 * and the document's color-scheme meta keeps the browser's own surfaces (form
 * controls, scrollbars) on the same side as the board.
 */
export function applyTheme(
  theme: Theme,
  documentRef: Document | null = typeof document === "undefined" ? null : document,
): void {
  if (!documentRef) return;
  const root = documentRef.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  documentRef.querySelector('meta[name="color-scheme"]')?.setAttribute("content", theme);
}

/** Persist first, then paint: a failed write still applies the choice. */
export function saveTheme(theme: Theme, storage: ThemeStorage | null = browserStorage()): Theme {
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // A full or disabled store must not stop the theme from changing.
  }
  applyTheme(theme);
  return theme;
}

/** Called once before React renders, so a reload lands in the saved palette. */
export function initTheme(storage: ThemeStorage | null = browserStorage()): Theme {
  const theme = readTheme(storage);
  applyTheme(theme);
  return theme;
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readTheme);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const choose = useCallback((next: Theme) => {
    setTheme(saveTheme(next));
  }, []);

  return [theme, choose] as const;
}
