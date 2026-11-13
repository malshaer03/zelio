// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MobileTickets } from "../src/web/components/mobile-tickets.js";
import type { State, Ticket } from "../src/web/lib/api.js";

function ticket(id: string, updated: string, state: State = "review"): Ticket {
  return {
    id,
    title: id,
    goal: "A goal",
    out_of_scope: "",
    acceptance: "",
    likely_files: [],
    attachments: [],
    state,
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
  describe("status filter", () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      act(() => {
        root.render(
          createElement(MobileTickets, {
            tickets: [
              ticket("T-review", "2026-01-01", "review"),
              ticket("T-blocked", "2026-01-02", "blocked"),
              ticket("T-todo", "2026-01-03", "todo"),
              ticket("T-done", "2026-01-04", "done"),
            ],
            profiles: [],
            runs: {},
            records: {},
            costs: {},
            onSelect: () => {},
            onSearch: () => {},
          }),
        );
      });
    });

    afterEach(() => {
      act(() => root.unmount());
      container.remove();
    });

    function chip(label: string): HTMLButtonElement {
      const found = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === label,
      );
      if (!found) throw new Error(`no chip ${label}`);
      return found;
    }

    function toggle(label: string) {
      act(() => {
        chip(label).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    }

    it("shows every ticket when no status is selected", () => {
      expect(chip("All tickets").getAttribute("aria-pressed")).toBe("true");
      expect(container.textContent).toContain("T-review");
      expect(container.textContent).toContain("T-blocked");
      expect(container.textContent).toContain("T-todo");
      expect(container.textContent).toContain("T-done");
    });

    it("shows tickets from every selected status and hides the rest", () => {
      toggle("Review");
      toggle("Blocked");
      expect(chip("Review").getAttribute("aria-pressed")).toBe("true");
      expect(chip("Blocked").getAttribute("aria-pressed")).toBe("true");
      expect(chip("All tickets").getAttribute("aria-pressed")).toBe("false");
      expect(container.textContent).toContain("T-review");
      expect(container.textContent).toContain("T-blocked");
      expect(container.textContent).not.toContain("T-todo");
      expect(container.textContent).not.toContain("T-done");
    });

    it("removes a status's tickets when it is deselected", () => {
      toggle("Review");
      toggle("Blocked");
      toggle("Blocked");
      expect(chip("Blocked").getAttribute("aria-pressed")).toBe("false");
      expect(container.textContent).toContain("T-review");
      expect(container.textContent).not.toContain("T-blocked");
    });

    it("returns to every ticket when the last status is deselected", () => {
      toggle("Complete");
      toggle("Complete");
      expect(chip("All tickets").getAttribute("aria-pressed")).toBe("true");
      expect(container.textContent).toContain("T-todo");
      expect(container.textContent).toContain("T-done");
    });

    it("shows the empty state when selected statuses match no ticket", () => {
      toggle("In Progress");
      expect(container.textContent).not.toContain("T-review");
      expect(container.textContent).toContain("No tickets found.");
    });
  });
});
