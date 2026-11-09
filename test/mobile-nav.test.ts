import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MobileNav } from "../src/web/components/mobile-nav.js";

describe("the phone's bottom nav", () => {
  it("shows four doors, the unread count, and marks More for secondary pages", () => {
    const html = renderToStaticMarkup(
      createElement(MobileNav, {
        page: "workflows",
        onNavigate: () => undefined,
        unread: 3,
      }),
    );
    for (const label of ["Home", "Inbox", "Tickets", "More"]) {
      expect(html).toContain(`aria-label="${label}"`);
      expect(html).toContain(`>${label}</span>`);
    }
    expect(html).toContain('aria-label="More" aria-current="page"');
    expect(html).toContain('data-notification-badge="true"');
    expect(html).toContain(">3</span>");
  });
});
