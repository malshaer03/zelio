import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MobileNav } from "../src/web/components/mobile-nav.js";

describe("the phone's bottom nav", () => {
  it("shows five labelled doors with the active page marked", () => {
    const html = renderToStaticMarkup(
      createElement(MobileNav, {
        page: "workflows",
        onNavigate: () => undefined,
        onSearch: () => undefined,
      }),
    );

    for (const label of ["Board", "Workflows", "Insights", "Agents", "Search"]) {
      expect(html).toContain(`aria-label="${label}"`);
      expect(html).toContain(`>${label}</span>`);
    }
    expect(html).toContain('aria-label="Workflows" aria-current="page"');
    expect(html).not.toContain("Projects");
  });
});
