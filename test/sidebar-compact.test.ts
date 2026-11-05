import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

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
