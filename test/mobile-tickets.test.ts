import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MobileTickets } from "../src/web/components/mobile-tickets.js";
import type { Ticket } from "../src/web/lib/api.js";

function ticket(id: string, updated: string): Ticket {
  return {
    id,
    title: id,
    goal: "A goal",
    out_of_scope: "",
    acceptance: "",
    likely_files: [],
    attachments: [],
    state: "review",
    profile: null,
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    created_at: updated,
    updated_at: updated,
    confirmed_at: null,
    comment_count: 2,
  };
}

describe("mobile tickets", () => {
  it("shows the newest tickets first with filter, sort, search and card details", () => {
    const html = renderToStaticMarkup(
      createElement(MobileTickets, {
        tickets: [ticket("T-older", "2026-01-01"), ticket("T-newer", "2026-02-01")],
        profiles: [],
        runs: {},
        records: {},
        costs: {},
        onSelect: () => {},
        onSearch: () => {},
      }),
    );
    expect(html).toContain('aria-label="Tickets"');
    expect(html).toContain("Filter tickets");
    expect(html).toContain("Sort tickets");
    expect(html).toContain('aria-label="Search tickets"');
    expect(html.indexOf("T-newer")).toBeLessThan(html.indexOf("T-older"));
    expect(html).toContain('aria-label="2 comments"');
  });
  it("shows an empty state", () => {
    const html = renderToStaticMarkup(
      createElement(MobileTickets, {
        tickets: [],
        profiles: [],
        runs: {},
        records: {},
        costs: {},
        onSelect: () => {},
        onSearch: () => {},
      }),
    );
    expect(html).toContain("No tickets found.");
  });
});
