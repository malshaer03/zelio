import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type NewTicket, type Ticket } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { memorySetupStore } from "../src/setup/config.js";

const PORT = 7470;
const HOST = `127.0.0.1:${PORT}`;

const complete = (title: string): NewTicket => ({
  title,
  goal: `Finish ${title}`,
  out_of_scope: "Everything else",
  acceptance: `${title} passes its check`,
  likely_files: ["README.md"],
});

afterEach(() => {
  vi.useRealTimers();
});

function post(app: ReturnType<typeof createApp>, token: string, path: string, body: unknown = {}) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      host: HOST,
      "x-zelio-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function tickets(app: ReturnType<typeof createApp>, token: string) {
  const response = await app.request(`http://${HOST}/api/tickets`, {
    headers: { host: HOST, "x-zelio-token": token },
  });
  return ((await response.json()) as { tickets: Ticket[] }).tickets;
}

describe("quick tickets", () => {
  it("keeps the spec gate for an ordinary proposed card", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, maxRunning: 0 });
    const ticket = db.createTicket({ ...complete("Ordinary"), acceptance: "" });

    const response = await post(app, token, `/api/tickets/${ticket.id}/confirm`);

    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain("spec is incomplete");
    expect(db.getTicket(ticket.id)?.state).toBe("proposed");
  });

  it("queues a complete quick card without parking it", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, maxRunning: 0 });

    const created = await post(app, token, "/api/tickets", {
      ...complete("Complete quick"),
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    const response = await post(app, token, `/api/tickets/${ticket.id}/confirm`);

    expect(response.status).toBe(200);
    expect(["queued", "in_progress"]).toContain(db.getTicket(ticket.id)?.state);
  });

  it("parks a gapped quick card in Todo, then queues it once the prepare pass fills it", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      prepare: async () => ({
        goal: "A finished gapped ticket.",
        out_of_scope: "Everything else.",
        acceptance: "The ticket runs and its check passes.",
        likely_files: ["README.md"],
      }),
    });

    const created = await post(app, token, "/api/tickets", {
      ...complete("Gapped quick"),
      acceptance: "",
      likely_files: [],
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;

    const response = await post(app, token, `/api/tickets/${ticket.id}/confirm`);
    const confirmed = ((await response.json()) as { ticket: Ticket }).ticket;
    expect(confirmed.state).toBe("todo");

    await vi.waitFor(
      () => {
        expect(db.getTicket(ticket.id)?.state).toBe("queued");
      },
      { timeout: 15_000, interval: 10 },
    );
    const prepared = db.getTicket(ticket.id)!;
    expect(prepared.goal).not.toBe("");
    expect(prepared.out_of_scope).not.toBe("");
    expect(prepared.acceptance).not.toBe("");
    expect(prepared.likely_files.length).toBeGreaterThan(0);
    expect((await tickets(app, token)).find((item) => item.id === ticket.id)?.state).toBe("queued");
  });

  it("answers create and confirm at once while the prepare pass is still running", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      prepare: () => new Promise<never>(() => undefined),
    });

    const started = Date.now();
    const created = await post(app, token, "/api/tickets", {
      title: "Slow planner",
      goal: "Slow planner",
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    const response = await post(app, token, `/api/tickets/${ticket.id}/confirm`, { quick: true });

    expect(response.status).toBe(200);
    expect(((await response.json()) as { ticket: Ticket }).ticket.state).toBe("todo");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("uses the planner's prepare turn to fill the gaps", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const seen: string[] = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      index: async () => null as never,
      plan: async (messages) => {
        seen.push(messages.at(-1)?.content ?? "");
        return {
          reply: "Filled it.",
          questions: [],
          cards: [
            {
              id: "c1",
              title: "Prepared quick",
              goal: "The prepared outcome.",
              out_of_scope: "Everything else.",
              acceptance: "The prepared check passes.",
              likely_files: ["README.md"],
              rationale: "",
              assumed: [],
              decided: [],
            },
          ],
        };
      },
    });

    const created = await post(app, token, "/api/tickets", {
      ...complete("Prepared quick"),
      goal: "",
      acceptance: "",
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    await post(app, token, `/api/tickets/${ticket.id}/confirm`);

    await vi.waitFor(
      () => {
        expect(db.getTicket(ticket.id)?.state).toBe("queued");
      },
      { timeout: 15_000, interval: 10 },
    );
    expect(seen.at(-1)).toContain("(prepare)");
    expect(db.getTicket(ticket.id)?.goal).toBe("The prepared outcome.");
    expect(db.getTicket(ticket.id)?.acceptance).toBe("The prepared check passes.");
  });

  it("turns Auto's raw goal into a structured outcome and retains the request", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    let prompt = "";
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      index: async () => null as never,
      plan: async (messages) => {
        prompt = messages.at(-1)?.content ?? "";
        return {
          reply: "Prepared it.",
          questions: [],
          cards: [
            {
              id: "c1",
              title: "Export button",
              goal: "Today: there is no export action. After: the user can export the view. Done when: selecting Export downloads the visible data.",
              out_of_scope: "Scheduled exports.",
              acceptance:
                "Selecting Export downloads the visible data; an export failure is shown and can be retried.",
              likely_files: ["README.md"],
              rationale: "",
              assumed: [],
              decided: [],
            },
          ],
        };
      },
    });

    const created = await post(app, token, "/api/tickets", {
      title: "Export button",
      goal: "Add an export button for the current view",
      out_of_scope: "",
      acceptance: "",
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    await post(app, token, `/api/tickets/${ticket.id}/confirm`);

    await vi.waitFor(() => expect(db.getTicket(ticket.id)?.state).toBe("queued"), {
      timeout: 15_000,
      interval: 10,
    });
    const prepared = db.getTicket(ticket.id)!;
    expect(prompt).toContain("Today: <current state>. After: <desired change>. Done when:");
    expect(prompt).toContain("Original user intent: Add an export button for the current view");
    expect(prepared.goal).toMatch(/^Today: .*\. After: .*\. Done when: /);
    expect(prepared.context).toContain(
      "Original user intent: Add an export button for the current view",
    );
  });

  it("keeps a failed prepare on the ticket and retries it next pass", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    let succeed = false;
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      prepare: async () => {
        if (!succeed) throw new Error("the planner went away");
        return {
          goal: "A finished gapped ticket.",
          out_of_scope: "Everything else.",
          acceptance: "The ticket runs and its check passes.",
          likely_files: ["README.md"],
        };
      },
    });

    const created = await post(app, token, "/api/tickets", {
      ...complete("Retried quick"),
      acceptance: "",
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    const response = await post(app, token, `/api/tickets/${ticket.id}/confirm`);
    expect(response.status).toBe(200);
    expect(db.getTicket(ticket.id)?.state).toBe("todo");

    await vi.waitFor(
      () => {
        expect(db.getTicket(ticket.id)?.prepare_error).toContain("planner went away");
      },
      { timeout: 15_000, interval: 10 },
    );
    expect(db.getTicket(ticket.id)?.state).toBe("todo");

    succeed = true;
    const other = db.createTicket({ ...complete("Next allocation"), quick: true });
    await post(app, token, `/api/tickets/${other.id}/confirm`);

    await vi.waitFor(
      () => {
        expect(db.getTicket(ticket.id)?.state).toBe("queued");
      },
      { timeout: 15_000, interval: 10 },
    );
    expect(db.getTicket(ticket.id)?.prepare_error).toBeNull();
  });

  it("turns each card the planner splits out of an Auto request into its own ticket", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      index: async () => null as never,
      plan: async () => ({
        reply: "Split it.",
        questions: [],
        cards: [plannedCard("c1", "Export CSV"), plannedCard("c2", "Export PDF")],
      }),
    });

    const created = await post(app, token, "/api/tickets", {
      title: "Exports",
      goal: "Add exports for the view",
      out_of_scope: "",
      acceptance: "",
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    await post(app, token, `/api/tickets/${ticket.id}/confirm`);

    await vi.waitFor(() => expect(db.getTicket(ticket.id)?.state).toBe("queued"), {
      timeout: 15_000,
      interval: 10,
    });
    await vi.waitFor(() => expect(db.listTickets()).toHaveLength(2), {
      timeout: 15_000,
      interval: 10,
    });
    expect(db.getTicket(ticket.id)?.title).toBe("Exports");
    expect(db.getTicket(ticket.id)?.goal).toBe(
      "Today: no export. After: Export CSV exists. Done when: selecting it downloads the view.",
    );

    const extra = db.listTickets().find((item) => item.id !== ticket.id)!;
    expect(extra.title).toBe("Export PDF");
    expect(extra.quick).toBe(true);
    expect(["todo", "queued"]).toContain(extra.state);
    expect(extra.context).toContain("Original user intent: Add exports for the view");
  });

  it("creates no extra ticket when the planner returns one card", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      index: async () => null as never,
      plan: async () => ({
        reply: "Filled it.",
        questions: [],
        cards: [plannedCard("c1", "Export CSV")],
      }),
    });

    const created = await post(app, token, "/api/tickets", {
      title: "Exports",
      goal: "Add exports for the view",
      out_of_scope: "",
      acceptance: "",
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    await post(app, token, `/api/tickets/${ticket.id}/confirm`);

    await vi.waitFor(() => expect(db.getTicket(ticket.id)?.state).toBe("queued"), {
      timeout: 15_000,
      interval: 10,
    });
    expect(db.listTickets()).toHaveLength(1);
  });

  it("does not duplicate split cards when a failed prepare is retried", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    let succeed = false;
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      index: async () => null as never,
      plan: async () => {
        if (!succeed) throw new Error("planner went away");
        return {
          reply: "Split it.",
          questions: [],
          cards: [plannedCard("c1", "Export CSV"), plannedCard("c2", "Export PDF")],
        };
      },
    });

    const created = await post(app, token, "/api/tickets", {
      title: "Exports",
      goal: "Add exports for the view",
      out_of_scope: "",
      acceptance: "",
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    await post(app, token, `/api/tickets/${ticket.id}/confirm`);

    await vi.waitFor(
      () => {
        expect(db.getTicket(ticket.id)?.prepare_error).toContain("planner went away");
      },
      { timeout: 15_000, interval: 10 },
    );
    expect(db.listTickets()).toHaveLength(1);
    expect(db.getTicket(ticket.id)?.state).toBe("todo");

    succeed = true;
    const other = db.createTicket({ ...complete("Next allocation"), quick: true });
    await post(app, token, `/api/tickets/${other.id}/confirm`);

    await vi.waitFor(() => expect(db.getTicket(ticket.id)?.state).toBe("queued"), {
      timeout: 15_000,
      interval: 10,
    });
    await vi.waitFor(() => expect(db.listTickets()).toHaveLength(3), {
      timeout: 15_000,
      interval: 10,
    });
    const titles = db.listTickets().map((item) => item.title);
    expect(titles.filter((title) => title === "Export PDF")).toHaveLength(1);
  });

  it("prepares on the board planner, not the machine setup's stale planner", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    db.setBoardSettings({ plannerHarness: "claude", plannerModel: "sonnet" });
    const turns: Array<{ model?: string; harness?: string }> = [];
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      setup: memorySetupStore({ harness: "claude" }),
      listModels: async () => ({ models: ["opus", "sonnet", "haiku"], error: null }),
      index: async () => null as never,
      plan: async (
        _messages,
        _brief,
        _draft,
        _board,
        _onStatus,
        _handoff,
        _mode,
        _onStats,
        _attachments,
        _images,
        _thinking,
        _research,
        _timeoutMs,
        _linkedBoards,
        model,
        turnHarness,
      ) => {
        turns.push({ model, harness: turnHarness });
        return {
          reply: "Filled it.",
          questions: [],
          cards: [plannedCard("c1", "Board planner quick")],
        };
      },
    });

    const created = await post(app, token, "/api/tickets", {
      ...complete("Board planner quick"),
      goal: "",
      acceptance: "",
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    await post(app, token, `/api/tickets/${ticket.id}/confirm`);

    await vi.waitFor(() => expect(db.getTicket(ticket.id)?.state).toBe("queued"), {
      timeout: 15_000,
      interval: 10,
    });
    expect(turns).toEqual([{ model: "sonnet", harness: "claude" }]);
  });

  it("fails the prepare pass loudly when the board planner's model is not on its harness", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    db.setBoardSettings({ plannerHarness: "claude", plannerModel: "gpt-6.1-terra" });
    let planCalls = 0;
    const app = createApp({
      db,
      token,
      port: PORT,
      maxRunning: 0,
      setup: memorySetupStore({ harness: "claude" }),
      listModels: async () => ({ models: ["opus", "sonnet", "haiku"], error: null }),
      index: async () => null as never,
      plan: async () => {
        planCalls += 1;
        return { reply: "", questions: [], cards: [] };
      },
    });

    const created = await post(app, token, "/api/tickets", {
      ...complete("Unlisted planner"),
      goal: "",
      acceptance: "",
      quick: true,
    });
    const ticket = ((await created.json()) as { ticket: Ticket }).ticket;
    await post(app, token, `/api/tickets/${ticket.id}/confirm`);

    await vi.waitFor(
      () => {
        expect(db.getTicket(ticket.id)?.prepare_error).toContain("gpt-6.1-terra");
      },
      { timeout: 15_000, interval: 10 },
    );
    expect(db.getTicket(ticket.id)?.prepare_error).toContain("claude");
    expect(planCalls).toBe(0);
    expect(db.getTicket(ticket.id)?.state).toBe("todo");
  });
});

function plannedCard(id: string, title: string) {
  return {
    id,
    title,
    goal: `Today: no export. After: ${title} exists. Done when: selecting it downloads the view.`,
    out_of_scope: "Scheduled exports.",
    acceptance: `${title} downloads the visible data; a failure is shown and can be retried.`,
    likely_files: ["README.md"],
    rationale: "",
    assumed: [],
    decided: [],
  };
}
