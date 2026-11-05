/**
 * The board's appearance is one choice, kept on this device.
 *
 * There is deliberately no "follow the system" value: the person picks, and
 * the pick is the only source of truth. Reading and writing localStorage can
 * throw (private windows, a locked-down browser), so both are best-effort and
 * a failure falls back to Light instead of taking the app down with it.
 */
export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "zelio.theme";
export const DEFAULT_THEME: Theme = "light";

export const THEME_OPTIONS: { id: Theme; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

export function isTheme(value: unknown): value is Theme {
  return value === "light" || value === "dark";
}

/** Unknown values are not guesses: they mean the stored choice is unusable. */
export function readTheme(): Theme {
  try {
    const stored = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
    return isTheme(stored) ? stored : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function writeTheme(theme: Theme): void {
  try {
    globalThis.localStorage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // A board with no storage still works; the choice just lasts this tab.
  }
}

/**
 * The attribute is the whole mechanism: `styles.css` holds both value sets for
 * the same tokens, so setting it repaints every surface without a reload.
 */
export function applyTheme(
  theme: Theme,
  root: HTMLElement | null = typeof document === "undefined" ? null : document.documentElement,
): void {
  root?.setAttribute("data-theme", theme);
}
