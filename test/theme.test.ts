// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";

import { SettingsPage } from "../src/web/components/pages.js";
import type { createApi } from "../src/web/lib/api.js";
import {
  applyTheme,
  initTheme,
  parseTheme,
  readTheme,
  saveTheme,
  THEME_STORAGE_KEY,
} from "../src/web/lib/theme.js";

function colorSchemeMeta(): HTMLMetaElement | null {
  return document.querySelector('meta[name="color-scheme"]');
}

beforeEach(() => {
  localStorage.clear();
  document.head.innerHTML = '<meta name="color-scheme" content="light" />';
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.colorScheme = "";
});

describe("the saved theme", () => {
  it("reads only Light or Dark, and treats anything else as Light", () => {
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("system")).toBe("light");
    expect(parseTheme(undefined)).toBe("light");

    expect(readTheme()).toBe("light");
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    expect(readTheme()).toBe("dark");
    localStorage.setItem(THEME_STORAGE_KEY, "garbage");
    expect(readTheme()).toBe("light");
  });

  it("survives a storage that refuses to answer", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readTheme(broken)).toBe("light");
    expect(() => saveTheme("dark", broken)).not.toThrow();
  });

  it("paints html and the color-scheme meta together", () => {
    applyTheme("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(colorSchemeMeta()?.content).toBe("dark");

    applyTheme("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(colorSchemeMeta()?.content).toBe("light");
  });

  it("remembers Dark through a reload", () => {
    saveTheme("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");

    // What a reload does: forget the DOM, then run the boot hook again.
    document.documentElement.removeAttribute("data-theme");
    colorSchemeMeta()?.setAttribute("content", "light");
    expect(initTheme()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(colorSchemeMeta()?.content).toBe("dark");
  });
});

const settingsPage = () =>
  renderToStaticMarkup(
    createElement(SettingsPage, {
      api: {
        saveSettings: async () => ({ maxAgents: 2, plannerThinking: "high" }),
      } as unknown as ReturnType<typeof createApi>,
      settings: {
        maxAgents: 2,
        plannerThinking: "high",
        testsFirstEnabled: true,
        plannerChoiceEnabled: false,
      },
      onSettings: () => undefined,
    }),
  );

describe("the Settings theme section", () => {
  it("offers exactly Light and Dark, with the current one marked", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    const html = settingsPage();

    expect((html.match(/role="radio"/g) ?? []).length).toBe(2);
    expect(html).toContain('data-theme-option="light"');
    expect(html).toContain('data-theme-option="dark"');
    expect(html).toContain(">Light<");
    expect(html).toContain(">Dark<");
    expect(html).not.toContain(">System<");

    const dark = html.match(/<button[^>]*data-theme-option="dark"[^>]*>/)?.[0] ?? "";
    const light = html.match(/<button[^>]*data-theme-option="light"[^>]*>/)?.[0] ?? "";
    expect(dark).toContain('aria-checked="true"');
    expect(light).toContain('aria-checked="false"');
  });

  it("marks Light when nothing valid was saved", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "nonsense");
    const html = settingsPage();
    const light = html.match(/<button[^>]*data-theme-option="light"[^>]*>/)?.[0] ?? "";
    const dark = html.match(/<button[^>]*data-theme-option="dark"[^>]*>/)?.[0] ?? "";
    expect(light).toContain('aria-checked="true"');
    expect(dark).toContain('aria-checked="false"');
  });
});
