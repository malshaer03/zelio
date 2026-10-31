import { describe, expect, it } from "vitest";

import { canTransition, checkSpec, describeRefusal } from "../src/db/lifecycle.js";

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
