import { describe, expect, it } from "vitest";

import { canTransition, checkSpec, describeRefusal, reviewEvidence } from "../src/db/lifecycle.js";

describe("spec gate", () => {
  it("refuses a partial spec and names every gap", () => {
    const result = checkSpec({ goal: "do auth" });
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual(["out_of_scope", "acceptance", "likely_files"]);
  });

  it("accepts a spec that can actually be checked", () => {
    const result = checkSpec({
      goal: "Sign in with Google",
      out_of_scope: "Password login",
      acceptance: "Clicking Sign in lands on the dashboard with a session cookie",
      likely_files: ["src/auth/google.ts"],
    });
    expect(result).toEqual({ ok: true, missing: [] });
  });
});

describe("state machine", () => {
  it("never lets a proposed card start work", () => {
    expect(canTransition("proposed", "in_progress")).toBe(false);
    expect(canTransition("todo", "in_progress")).toBe(false);
    expect(describeRefusal("todo", "in_progress")).toBe("only a queued ticket can start");
  });

  it("walks the legal path and stops at the end", () => {
    const path = ["proposed", "todo", "queued", "in_progress", "review", "done"] as const;
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransition(path[i]!, path[i + 1]!)).toBe(true);
    }
    expect(canTransition("review", "done")).toBe(true);
    expect(canTransition("done", "in_progress")).toBe(false);
    expect(canTransition("cancelled", "todo")).toBe(false);
  });

  it("allows exactly the two ways back out of a stall", () => {
    expect(canTransition("blocked", "in_progress")).toBe(true);
    expect(canTransition("review", "in_progress")).toBe(true);
    expect(canTransition("blocked", "done")).toBe(false);
  });
});

describe("review evidence", () => {
  it("refuses a review with no done comment", () => {
    const result = reviewEvidence([]);
    expect(result.ok).toBe(false);
    expect(result.note).toContain("done comment");
  });

  it("refuses a done comment with no Verification line", () => {
    const result = reviewEvidence([
      { type: "done", text: "Implemented; PR: https://example.com/1" },
    ]);
    expect(result.ok).toBe(false);
    expect(result.note).toContain("Verification:");
  });

  it("requires passed current-run evidence and verified acceptance", () => {
    const comments = [{ type: "done", text: "Implemented. Verification: pnpm test — passed." }];
    const evidence = {
      command: "pnpm test",
      outcome: "passed" as const,
      acceptance: "verified" as const,
    };
    expect(reviewEvidence(comments, evidence)).toEqual({ ok: true });
    for (const outcome of ["failed", "skipped", "not_run"] as const) {
      expect(reviewEvidence(comments, { ...evidence, outcome }).ok).toBe(false);
    }
    expect(reviewEvidence(comments, { ...evidence, acceptance: "unverified" }).ok).toBe(false);
    expect(reviewEvidence(comments, { ...evidence, command: "pnpm check" }).ok).toBe(false);
    expect(reviewEvidence(comments).ok).toBe(false);
  });

  it("does not let none with a reason stand in for required verification", () => {
    const result = reviewEvidence([
      {
        type: "done",
        text: "Copy updated. Verification: none — no command applies to a label change.",
      },
    ]);
    expect(result.ok).toBe(false);
    expect(result.note).toContain("current-run");
  });

  it("refuses a Verification line that names no command", () => {
    const result = reviewEvidence([
      { type: "done", text: "Implemented. Verification: looks right to me." },
    ]);
    expect(result.ok).toBe(false);
    expect(result.note).toContain("must name a command");
  });

  it("uses the newest done comment but still requires current-run evidence", () => {
    const result = reviewEvidence(
      [
        { type: "done", text: "First pass. Verification: none — draft." },
        { type: "done", text: "Final pass. Verification: pnpm test — 4 passed." },
      ],
      { command: "pnpm test", outcome: "passed", acceptance: "verified" },
    );
    expect(result.ok).toBe(true);
  });
});
