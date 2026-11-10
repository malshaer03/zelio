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
      canWrite,
    }),
  );
}

describe("ticket status controls", () => {
  it("does not offer status-changing buttons online or offline", () => {
    expect(render(true)).not.toContain("data-move-to");
    expect(render(false)).not.toContain("data-move-to");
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
        initialActionsOpen: true,
      }),
    );
    expect(html).toContain("only available on the Mac");
    expect(html).not.toContain("Delete ticket");
  });
});
