import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Ticket } from "../src/web/lib/api.js";
import { TicketPanel } from "../src/web/components/ticket-panel.js";

const ticket: Ticket = {
  id: "T-1234abcd",
  title: "Move me",
  goal: "A goal.",
  out_of_scope: "",
  acceptance: "",
  likely_files: [],
  attachments: [],
  state: "in_progress",
  profile: "developer",
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  confirmed_at: null,
};

function render(canWrite: boolean) {
  return renderToStaticMarkup(
    createElement(TicketPanel, {
      ticket,
      comments: [],
      onClose: () => undefined,
      onMove: () => undefined,
      canWrite,
    }),
  );
}

describe("mobile move controls", () => {
  it("offers the state machine's next states as touch targets", () => {
    const html = render(true);
    expect(html).toContain('data-move-to="blocked"');
    expect(html).toContain('data-move-to="review"');
    expect(html).not.toContain('data-move-to="done"');
  });

  it("disables every move while the Mac is offline", () => {
    const html = render(false);
    expect(html).toMatch(/data-move-to="review"[^>]*disabled/);
    expect(html).toContain('data-move-to="blocked"');
  });
});

describe("a ticket still in To Do", () => {
  it("offers Queue and Cancel, not an empty move row", () => {
    const html = renderToStaticMarkup(
      createElement(TicketPanel, {
        ticket: { ...ticket, state: "todo" },
        comments: [],
        onClose: () => undefined,
        onMove: () => undefined,
      }),
    );
    expect(html).toContain('data-move-to="queued"');
    expect(html).toContain('data-move-to="cancelled"');
    expect(html).toContain(">Queue<");
    expect(html).toContain(">Cancel<");
  });
});

describe("ticket delete capability", () => {
  it("does not offer delete on a tunnel session", () => {
    const html = renderToStaticMarkup(
      createElement(TicketPanel, {
        ticket,
        comments: [],
        onClose: () => undefined,
        canDelete: false,
        initialRail: "settings",
      }),
    );
    expect(html).toContain("only available on the Mac");
    expect(html).not.toContain("Delete ticket");
  });
});
