import { useCallback, useEffect, useState } from "react";

export type Theme = "light" | "dark";

/**
 * The one storage key the board writes for this setting. `index.html` reads the
 * same key before the first paint, so a reload lands on the right palette
 * instead of flashing light on the way in.
 */
export const THEME_KEY = "zelio.theme";

function readTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light";
  } catch {
    // Storage can be blocked outright, and then light is simply the theme.
    return "light";
  }
}

/**
 * Light until someone says otherwise. Following `prefers-color-scheme` would
 * mean the board changing under a person who never asked, and a "system" option
 * makes the toggle answer a question nobody asked it. One switch, two states,
 * remembered.
 *
 * The theme is an attribute on `<html>` rather than a class on a component, so
 * portalled dialogs and the tokens in styles.css follow it without each of them
 * being told which theme is on.
 */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Nothing breaks: the choice survives until this tab is closed.
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }, []);

  return { theme, toggleTheme } as const;
}
