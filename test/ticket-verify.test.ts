import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { normaliseVerify, ZelioDb, type Ticket } from "../src/db/db.js";
import { OUTPUT_CONTRACT, TICKET_RULES } from "../src/orchestrator/contract.js";
import { normaliseCard, parsePlan } from "../src/orchestrator/runtime.js";
import { buildTicketPrompt } from "../src/run/prompt.js";

const check = (label: string, command: string) => ({ label, command });

/** The store's raw handle, so a test can write a malformed column the way an old row would. */
function rawDb(db: ZelioDb): DatabaseSync {
  return (db as unknown as { db: DatabaseSync }).db;
}

describe("normaliseVerify", () => {
  it("keeps valid checks and trims them", () => {
    expect(
      normaliseVerify([{ label: "  title test ", command: " pnpm test test/a.test.ts " }]),
    ).toEqual([check("title test", "pnpm test test/a.test.ts")]);
  });

  it("drops invalid, empty and overlong entries silently", () => {
    expect(
      normaliseVerify([
        { label: "", command: "pnpm test" },
        { label: "   ", command: "pnpm test" },
        { label: "no command" },
        { label: 3, command: "pnpm test" },
        "pnpm test",
        null,
        { label: "x".repeat(81), command: "pnpm test" },
        { label: "long", command: "y".repeat(301) },
        check("kept", "pnpm test a.test.ts"),
      ]),
    ).toEqual([check("kept", "pnpm test a.test.ts")]);
  });

  it("accepts the length limits exactly", () => {
    expect(normaliseVerify([{ label: "x".repeat(80), command: "y".repeat(300) }])).toHaveLength(1);
  });

  it("caps the list at six", () => {
    const many = Array.from({ length: 9 }, (_, i) => check(`c${i}`, `pnpm test t${i}.test.ts`));
    const kept = normaliseVerify(many);
    expect(kept).toHaveLength(6);
    expect(kept[5]?.label).toBe("c5");
  });

  it("reads a non-array as no checks", () => {
    expect(normaliseVerify("pnpm test")).toEqual([]);
    expect(normaliseVerify(undefined)).toEqual([]);
    expect(normaliseVerify({ label: "a", command: "b" })).toEqual([]);
  });
});

describe("verify in the ticket store", () => {
  it("round trips checks through create and read", () => {
    const db = new ZelioDb(":memory:");
    const created = db.createTicket({
      title: "Filter the board",
      verify: [check("title filter test", "pnpm test test/top-bar.test.ts"), check("", "x")],
    });

    expect(created.verify).toEqual([check("title filter test", "pnpm test test/top-bar.test.ts")]);
    expect(db.getTicket(created.id)?.verify).toEqual([
      check("title filter test", "pnpm test test/top-bar.test.ts"),
    ]);
    db.close();
  });

  it("reads a ticket without checks as an empty list", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({ title: "Old card" });

    expect(db.getTicket(ticket.id)?.verify).toEqual([]);
    db.close();
  });

  it("reads a malformed column as an empty list, never a crash", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({ title: "Broken row" });
    rawDb(db).prepare("UPDATE tickets SET verify = ? WHERE id = ?").run("not json", ticket.id);

    expect(db.getTicket(ticket.id)?.verify).toEqual([]);
    db.close();
  });

  it("clears checks when a spec update carries an explicit empty list", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({
      title: "Clear checks",
      verify: [check("a", "pnpm test a.test.ts")],
    });

    db.updateSpec(ticket.id, { verify: [] });
    expect(db.getTicket(ticket.id)?.verify).toEqual([]);
    db.close();
  });

  it("keeps checks when a spec update has no verify key", () => {
    const db = new ZelioDb(":memory:");
    const ticket = db.createTicket({
      title: "Keep checks",
      verify: [check("a", "pnpm test a.test.ts")],
    });

    db.updateSpec(ticket.id, { goal: "A new goal." });
    expect(db.getTicket(ticket.id)?.verify).toEqual([check("a", "pnpm test a.test.ts")]);

    db.updateSpec(ticket.id, { verify: [check("b", "pnpm test b.test.ts")] });
    expect(db.getTicket(ticket.id)?.verify).toEqual([check("b", "pnpm test b.test.ts")]);
    db.close();
  });
});

describe("verify in planner cards", () => {
  it("keeps verify on a parsed card and drops bad entries", () => {
    const card = normaliseCard({
      id: "c1",
      title: "Filter",
      verify: [
        check("title filter test", "pnpm test test/top-bar.test.ts"),
        { label: "" },
      ] as never,
    });

    expect(card.verify).toEqual([check("title filter test", "pnpm test test/top-bar.test.ts")]);
  });

  it("parses the example card in the output contract", () => {
    const plan = parsePlan(OUTPUT_CONTRACT);

    expect(plan.cards[0]?.verify).toEqual([
      check("title filter test", "pnpm test test/top-bar.test.ts"),
    ]);
  });

  it("tells the planner not to put process instructions on the card", () => {
    expect(TICKET_RULES).toContain("Board-owned process stays out of the card");
    expect(TICKET_RULES).toContain("say so plainly in `reply` before they confirm");
    expect(TICKET_RULES).toContain("Preserve executable constraints on implementation");
  });
});

const ticketWith = (verify: Ticket["verify"]): Ticket => ({
  id: "T-1",
  title: "Filter the board",
  goal: "Find a ticket by title.",
  out_of_scope: "Full-text search.",
  acceptance: "Typing filters the board.",
  likely_files: ["src/web/App.tsx"],
  attachments: [],
  verify,
  state: "in_progress",
  profile: "developer",
  thinking: null,
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  quick: false,
  prepare_error: null,
  pr_url: null,
  created_at: "",
  updated_at: "",
  confirmed_at: null,
});

describe("verify in the developer brief", () => {
  it("lists the checks under a Verify section when there are some", () => {
    const prompt = buildTicketPrompt(
      ticketWith([check("title filter test", "pnpm test test/top-bar.test.ts")]),
    );

    expect(prompt).toContain("## Verify");
    expect(prompt).toContain("- title filter test: `pnpm test test/top-bar.test.ts`");
    // The checks are a floor, not the definition of done: a brief that said
    // they decide it taught the run to stop at green.
    expect(prompt).toContain("The board runs these after your turn ends. They are the minimum");
    expect(prompt).toContain("done means the person gets what they asked for");
    expect(prompt).not.toContain("they decide whether the ticket is done");
  });

  it("has no Verify section when there are none", () => {
    expect(buildTicketPrompt(ticketWith([]))).not.toContain("## Verify");
  });
});
