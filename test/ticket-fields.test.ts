import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Ticket } from "../src/web/lib/api.js";
import { FieldText, TicketFields } from "../src/web/components/ticket-panel.js";

function ticket(patch: Partial<Ticket> = {}): Ticket {
  return {
    id: "T-1",
    title: "Google sign-in for the dashboard",
    goal: "Sign in with Google instead of a magic link",
    out_of_scope: "Anything this ticket doesn't name.",
    acceptance: "Clicking Sign in lands on the dashboard",
    likely_files: ["src/auth/google.ts"],
    attachments: [],
    state: "blocked",
    profile: "developer",
    blocker_kind: "needs_human",
    blocker_reason: "The OAuth redirect has to be registered on your account",
    blocker_unblock: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    confirmed_at: new Date().toISOString(),
    ...patch,
  };
}

function fields(patch: Partial<Ticket> = {}): string {
  return renderToStaticMarkup(createElement(TicketFields, { ticket: ticket(patch) }));
}

describe("the ticket view's spec fields", () => {
  it("gives each field its own labelled block", () => {
    const html = fields({ state: "review" });

    for (const label of ["Goal", "Out of scope", "Acceptance", "Likely files"]) {
      expect(html).toContain(`data-ticket-field="${label}"`);
    }
    // One block per field, so the labels can't merge into a run-on paragraph.
    expect(html.match(/data-ticket-field=/g)).toHaveLength(4);
  });

  it("shows the planner's facts when the card carries them", () => {
    const html = fields({
      state: "review",
      context: ["src/auth/google.ts:12 — the callback is registered there"],
    });

    expect(html).toContain('data-ticket-field="Context"');
    expect(html).toContain("src/auth/google.ts:12");
    expect(html.match(/data-ticket-field=/g)).toHaveLength(5);
  });

  it("shows a planner handoff when the ticket has one", () => {
    const html = fields({ plan: "## User journey\nThe operator retries the request." });
    expect(html).toContain('data-ticket-field="Planner handoff"');
    expect(html).toContain("The operator retries the request.");
  });

  it("keeps the stored line breaks of a field", () => {
    const html = fields({ goal: "First line\nSecond line\n\nFourth line" });

    expect(html).toContain("First line");
    expect(html).toContain("Second line");
    expect(html).toContain("Fourth line");
    // Each source line is its own block rather than one merged paragraph.
    expect(html).toContain("First line</p><p");
    expect(html).toContain("Second line</p><p");
  });

  it("starts list lines with their marker on an indented line", () => {
    const html = fields({
      acceptance: "Register the client:\n1. Open the console\n- Add the callback URL",
    });

    expect(html).toContain('data-line="list"');
    expect(html).toContain(">1. Open the console");
    expect(html).toContain(">- Add the callback URL");
    expect(html).toContain("-indent-3 pl-3");
  });

  it("links a URL in goal or acceptance and opens it in a new tab", () => {
    const html = fields({
      goal: "Follow https://console.cloud.google.com/apis/credentials",
      acceptance: "Callback at http://localhost:3000/auth/callback works",
    });

    expect(html).toContain(
      '<a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer"',
    );
    expect(html).toContain(
      '<a href="http://localhost:3000/auth/callback" target="_blank" rel="noreferrer"',
    );
  });
});

describe("a blocked ticket's note", () => {
  it("renders its unblock steps as a list, one line per source line", () => {
    const html = fields({
      blocker_unblock: "1. Console → Credentials → OAuth client\n2. Add the callback URL",
    });

    expect(html).toContain('data-ticket-field="Blocker"');
    expect(html).toContain("Unblock");
    expect(html).toContain(">1. Console → Credentials → OAuth client");
    expect(html).toContain(">2. Add the callback URL");
  });

  it("stays out of a ticket that is not blocked", () => {
    const html = fields({ state: "review" });
    expect(html).not.toContain('data-ticket-field="Blocker"');
  });
});

describe("FieldText", () => {
  it("leaves a blank line as a gap instead of dropping it", () => {
    const html = renderToStaticMarkup(createElement(FieldText, { text: "a\n\nb" }));
    expect(html.match(/<p /g)).toHaveLength(3);
    expect(html).toContain("\u00a0");
  });
});
