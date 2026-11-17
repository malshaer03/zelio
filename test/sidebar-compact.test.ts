// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MobileMore } from "../src/web/components/mobile-pages.js";
import { Sidebar } from "../src/web/components/sidebar.js";

describe("phone rail", () => {
  it("keeps the board and drops the Mac-only settings and pairing", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        page: "board",
        onNavigate: () => undefined,
        connected: true,
        compact: true,
      }),
    );
    expect(html).toContain("Board");
    expect(html).not.toContain("Settings");
    expect(html).not.toContain("Pair phone");
  });
});

describe("home button", () => {
  it("shows the app icon instead of a placeholder glyph", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        page: "board",
        onNavigate: () => undefined,
        connected: true,
      }),
    );
    expect(html).toContain('<img src="/icons/icon-192.png" alt="Zelio"');
    expect(html).toContain('aria-label="Zelio home"');
    expect(html).not.toContain("lucide-box");
  });
});

describe("desktop rail", () => {
  const labels = ["Board", "Repos", "Workflows", "Providers", "Skills", "Profile", "Settings"];

  it("lists the tabs in order and leaves Insights out", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        page: "board",
        onNavigate: () => undefined,
        connected: true,
      }),
    );
    expect(html).not.toContain("Insights");
    const at = labels.map((label) => html.indexOf(`aria-label="${label}"`));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("navigates to each tab when it is clicked", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const visited: string[] = [];
    act(() => {
      root.render(
        createElement(Sidebar, {
          page: "board",
          onNavigate: (page) => visited.push(page),
          connected: true,
        }),
      );
    });
    const buttons = [...container.querySelectorAll<HTMLButtonElement>("nav button")];
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(labels);
    act(() => {
      for (const button of buttons)
        button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(visited).toEqual([
      "board",
      "projects",
      "workflows",
      "integrations",
      "skills",
      "profile",
      "settings",
    ]);
    act(() => root.unmount());
    container.remove();
  });
});

describe("phone more page", () => {
  it("lists the other tabs without Insights", () => {
    const html = renderToStaticMarkup(createElement(MobileMore, { onNavigate: () => undefined }));
    expect(html).not.toContain("Insights");
    expect(html).toContain("Repos");
    expect(html).toContain("Providers");
    expect(html).toContain("Settings");
  });
});
