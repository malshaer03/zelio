// @vitest-environment happy-dom
import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SettingsPage } from "../src/web/components/pages.js";
import {
  applyTheme,
  DEFAULT_THEME,
  readTheme,
  THEME_STORAGE_KEY,
  writeTheme,
  type Theme,
} from "../src/web/lib/theme.js";

/** The smallest shell that owns the theme the way App does. */
function Harness() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => {
    applyTheme(theme);
    writeTheme(theme);
  }, [theme]);
  return createElement(SettingsPage, { theme, onTheme: setTheme });
}

describe("theme picker", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    vi.restoreAllMocks();
  });

  it("labels the control Theme and offers Light and Dark", () => {
    const html = renderToStaticMarkup(
      createElement(SettingsPage, { theme: "light", onTheme() {} }),
    );
    expect(html).toContain("Theme");
    expect(html).toContain(">Light<");
    expect(html).toContain(">Dark<");
    expect(html).toContain('aria-label="Theme"');
  });

  it("applies data-theme on pick, without a reload, and remembers it", () => {
    act(() => root.render(createElement(Harness)));

    const dark = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Dark",
    );
    expect(dark).toBeDefined();

    act(() => dark?.click());
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(dark?.getAttribute("aria-pressed")).toBe("true");

    const light = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Light",
    );
    act(() => light?.click());
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("renders the stored dark choice on mount", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    act(() => root.render(createElement(Harness)));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });
});

describe("theme fallbacks", () => {
  afterEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    vi.restoreAllMocks();
  });

  it("falls back to Light when nothing is stored", () => {
    expect(readTheme()).toBe(DEFAULT_THEME);
    expect(DEFAULT_THEME).toBe("light");
  });

  it("falls back to Light when the stored value is not recognised", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "solarized");
    expect(readTheme()).toBe("light");
  });

  it("still renders when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });

    expect(() => readTheme()).not.toThrow();
    expect(readTheme()).toBe("light");
    expect(() => writeTheme("dark")).not.toThrow();

    const html = renderToStaticMarkup(
      createElement(SettingsPage, { theme: readTheme(), onTheme() {} }),
    );
    expect(html).toContain("Theme");
    expect(html).toContain("Board settings");
  });

  it("writes the attribute on the given root", () => {
    const root = document.createElement("div");
    applyTheme("dark", root);
    expect(root.getAttribute("data-theme")).toBe("dark");
    applyTheme("light", root);
    expect(root.getAttribute("data-theme")).toBe("light");
  });
});
