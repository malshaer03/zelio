import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsPage, ThemeSwitch } from "../src/web/components/pages.js";
import { parseTheme, readStoredTheme, THEME_KEY, type Theme } from "../src/web/lib/use-theme.js";

const settings = (theme: Theme) => renderToStaticMarkup(createElement(SettingsPage, { theme }));

const toggle = (theme: Theme) =>
  renderToStaticMarkup(createElement(ThemeSwitch, { theme, onChange: () => undefined }));

describe("the theme setting", () => {
  it("renders a labelled Dark theme control in both themes", () => {
    const light = settings("light");
    const dark = settings("dark");

    for (const html of [light, dark]) {
      expect(html).toContain("Dark theme");
      expect(html).toContain('type="checkbox"');
      expect(html).toContain('role="switch"');
      expect(html).toContain('aria-label="Dark theme"');
    }

    expect(light).toContain('data-theme="light"');
    expect(light).toContain('aria-checked="false"');
    expect(light).not.toMatch(/<input[^>]*checked=""/);

    expect(dark).toContain('data-theme="dark"');
    expect(dark).toContain('aria-checked="true"');
    expect(dark).toMatch(/<input[^>]*checked=""/);
  });

  it("keeps the switch itself in step with the active theme", () => {
    expect(toggle("light")).not.toMatch(/<input[^>]*checked=""/);
    expect(toggle("dark")).toMatch(/<input[^>]*checked=""/);
  });

  it("falls back to light for a value it did not write", () => {
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("auto")).toBe("light");
    expect(parseTheme("")).toBe("light");
    expect(parseTheme(null)).toBe("light");
  });

  describe("storage", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("restores the saved choice", () => {
      vi.stubGlobal("window", {
        localStorage: { getItem: (key: string) => (key === THEME_KEY ? "dark" : null) },
      });
      expect(readStoredTheme()).toBe("dark");
    });

    it("renders light when the stored value is junk", () => {
      vi.stubGlobal("window", { localStorage: { getItem: () => "sepia" } });
      expect(readStoredTheme()).toBe("light");
    });

    it("loads light when the browser blocks storage", () => {
      vi.stubGlobal("window", {
        localStorage: {
          getItem: () => {
            throw new Error("storage is blocked");
          },
        },
      });
      expect(readStoredTheme()).toBe("light");
    });
  });
});
