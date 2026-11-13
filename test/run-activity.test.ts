import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { RunStatus } from "../src/run/types.js";
import { RunActivity } from "../src/web/components/run-activity.js";
import { TicketCard } from "../src/web/components/ticket-card.js";
import { readRunStatus } from "../src/web/lib/api.js";

describe("run activity on the board", () => {
  it("reads a live token total off the run status", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading src/server/app.ts",
          tool: "read",
          startedAt: Date.now(),
          phase: "running",
          tokens: { input: 1162, output: 2 },
        },
      }),
    });

    expect(readRunStatus(event)?.tokens).toEqual({ input: 1162, output: 2, cost: null });
  });

  it("ignores a half-written token total instead of showing a wrong number", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading",
          startedAt: Date.now(),
          phase: "running",
          tokens: { input: 1162 },
        },
      }),
    });

    expect(readRunStatus(event)?.tokens).toBeUndefined();
  });

  it("puts the run's own cost on the card, not only inside the ticket", () => {
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading src/server/app.ts",
          tool: "read",
          startedAt: Date.now(),
          phase: "running",
          tokens: { input: 1162, output: 2, cost: 0.42 },
        },
      }),
    );

    expect(html).toContain("$0.42");
    expect(html).toContain('data-run-cost="0.42"');
  });

  it("says a run's cost was never reported instead of printing $0.00", () => {
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading src/server/app.ts",
          tool: "read",
          startedAt: Date.now(),
          phase: "done",
          tokens: { input: 1162, output: 2, cost: null },
        },
      }),
    );

    expect(html).toContain("Cost not reported");
    expect(html).not.toContain("$0.00");
  });

  it("reads the last terminal lines from the event stream", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Running tests",
          tool: "bash",
          startedAt: Date.now(),
          phase: "running",
          tail: ["PASS src/app.test.ts", "3 passed"],
        },
      }),
    });

    expect(readRunStatus(event)?.tail).toEqual(["PASS src/app.test.ts", "3 passed"]);
  });

  it("reads the action trace off the event stream, failed output included", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Thinking",
          tool: null,
          startedAt: Date.now(),
          phase: "running",
          actions: [
            {
              id: "action-1",
              tool: "bash",
              name: "Bash",
              detail: "pnpm test",
              label: "Running pnpm test",
              state: "failed",
              startedAt: 1_000,
              endedAt: 9_000,
              output: "FAIL src/app.test.ts",
            },
            // A malformed row is dropped; the trace still keeps the real one.
            { id: 7, label: null },
          ],
        },
      }),
    });

    expect(readRunStatus(event)?.actions).toEqual([
      {
        id: "action-1",
        tool: "bash",
        name: "Bash",
        detail: "pnpm test",
        label: "Running pnpm test",
        state: "failed",
        startedAt: 1_000,
        endedAt: 9_000,
        output: "FAIL src/app.test.ts",
      },
    ]);
  });

  it("reads the run's end time from the event stream", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Run finished",
          tool: null,
          startedAt: 1_000,
          endedAt: 61_000,
          phase: "done",
        },
      }),
    });

    expect(readRunStatus(event)?.endedAt).toBe(61_000);
  });

  it("shows a run's elapsed time in seconds, minutes and hours without padding", () => {
    const startedAt = Date.now() - 60 * 60_000;
    const htmlFor = (elapsedMs: number) =>
      renderToStaticMarkup(
        createElement(RunActivity, {
          run: {
            ticketId: "T-123",
            runId: "run1",
            label: "Run finished",
            tool: null,
            startedAt,
            endedAt: startedAt + elapsedMs,
            phase: "done",
          },
        }),
      );

    expect(htmlFor(45_000)).toContain("· 45s");
    expect(htmlFor(125_000)).toContain("· 2m 5s");
    expect(htmlFor(125_000)).not.toContain("02m");
    expect(htmlFor(125_000)).not.toContain("05s");
    expect(htmlFor(3_725_000)).toContain("· 1h 2m 5s");
    expect(htmlFor(65_000)).toContain("· 1m 5s");
  });

  it("reads a backwards clock as 0s rather than a negative duration", () => {
    const startedAt = Date.now();
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run1",
          label: "Run finished",
          tool: null,
          startedAt,
          // Clock skew: the stamp on the end is older than the start.
          endedAt: startedAt - 5_000,
          phase: "done",
        },
      }),
    );

    expect(html).toContain("· 0s");
    expect(html).not.toContain("-0s");
    expect(html).not.toMatch(/·\s*[-\u2212]/);
  });

  it("freezes a finished run's duration instead of counting after it ended", () => {
    const endedAt = Date.now() - 60_000;
    const startedAt = endedAt - 125_000;
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Run finished",
          tool: null,
          startedAt,
          endedAt,
          phase: "done",
        },
      }),
    );

    expect(html).toContain("Run finished");
    expect(html).toContain("· 2m 5s");
  });

  it("keeps a finished run frozen at its endedAt while a newer run is live", () => {
    vi.useFakeTimers();
    try {
      const now = new Date("2024-01-01T00:00:00Z").getTime();
      vi.setSystemTime(now);
      const finished = {
        ticketId: "T-123",
        runId: "run1",
        label: "Run finished",
        tool: null,
        startedAt: now - 45_000,
        endedAt: now,
        phase: "done" as const,
      };
      const render = () => renderToStaticMarkup(createElement(RunActivity, { run: finished }));

      expect(render()).toContain("· 45s");
      // An hour later the finished run still reports the span it really took,
      // even though a newer run would by now be live beside it.
      vi.setSystemTime(now + 60 * 60_000);
      expect(render()).toContain("· 45s");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the live label without calling it ticket status", () => {
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "Reading README.md",
          tool: "read",
          startedAt: Date.now(),
          phase: "running",
        },
      }),
    );

    expect(html).toContain("Reading README.md");
    expect(html).toContain('data-run-phase="running"');
    expect(html).toContain("animate-spin");
  });

  it("keeps a stall a stall instead of reading it as running", () => {
    const event = new MessageEvent("run_status", {
      data: JSON.stringify({
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "No status reported",
          tool: null,
          startedAt: Date.now(),
          phase: "stalled",
        },
      }),
    });

    // A phase the client does not recognise is read as `running`, which would
    // put a spinner on a card with nothing behind it: the bug this fixes.
    expect(readRunStatus(event)?.phase).toBe("stalled");

    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-1",
          label: "No status reported",
          tool: null,
          startedAt: Date.now(),
          phase: "stalled",
        },
      }),
    );

    expect(html).toContain("No status reported");
    expect(html).toContain('data-run-phase="stalled"');
    expect(html).not.toContain("animate-spin");
  });

  it("counts attempts on the card instead of hiding the retry", () => {
    const html = renderToStaticMarkup(
      createElement(RunActivity, {
        run: {
          ticketId: "T-123",
          runId: "run-2",
          label: "Attempt 2 of 2",
          tool: null,
          startedAt: Date.now(),
          phase: "running",
          attempt: 2,
          attempts: 2,
        },
      }),
    );

    expect(html).toContain("2 of 2");
  });

  it("offers the one move a person can make on a stalled card", () => {
    const stalled: RunStatus = {
      ticketId: "T-1",
      runId: "run-1",
      label: "No status reported",
      tool: null,
      startedAt: Date.now(),
      phase: "stalled",
      error: "the agent finished without reporting a status",
    };

    const card = (phase: RunStatus["phase"]) =>
      renderToStaticMarkup(
        createElement(TicketCard, {
          ticket: {
            id: "T-1",
            title: "Add email digests",
            goal: "One digest per thread per day",
            out_of_scope: "Per-user frequency",
            acceptance: "3 comments produce 1 digest",
            likely_files: ["src/digest/"],
            attachments: [],
            state: "in_progress",
            profile: "developer",
            blocker_kind: null,
            blocker_reason: null,
            blocker_unblock: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            confirmed_at: new Date().toISOString(),
          },
          run: { ...stalled, phase },
          onMove: () => undefined,
        }),
      );

    // Nothing is running, so the card cannot only describe the problem: the
    // diff is sitting in the worktree and review is one click away.
    expect(card("stalled")).toContain("Move to review");
    expect(card("running")).not.toContain("Move to review");
  });
});
