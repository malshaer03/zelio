import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkStoredLogin, fetchMe, whoamiCommand } from "../src/cloud/command.js";
import { resolveConfig } from "../src/cloud/config.js";
import { saveCredentials } from "../src/cloud/credentials.js";

const API = "http://127.0.0.1:9";
const config = resolveConfig({ issuer: "http://127.0.0.1:8", clientId: "zelio-cli", apiUrl: API });

function answer(status: number, body?: unknown): typeof fetch {
  return (async () =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
}

describe("fetchMe and an inactive plan", () => {
  it("reads a 402 as plan_required with the server's message and https link", async () => {
    const result = await fetchMe(
      config,
      "token",
      answer(402, { message: "Your beta has ended.", url: "https://zelio.dev/pricing" }),
    );
    expect(result).toEqual({
      ok: false,
      kind: "plan_required",
      message: "Your beta has ended.\n  https://zelio.dev/pricing",
    });
  });

  it("falls back to a default message for a bare 402", async () => {
    const result = await fetchMe(config, "token", answer(402));
    expect(result.ok).toBe(false);
    if (result.ok || result.kind !== "plan_required") throw new Error("expected plan_required");
    expect(result.message).toMatch(/active Zelio plan/);
  });

  it("treats a 403 as plan_required only when it carries the code", async () => {
    expect(await fetchMe(config, "token", answer(403, { code: "plan_required" }))).toMatchObject({
      kind: "plan_required",
    });
    expect(await fetchMe(config, "token", answer(403, { code: "forbidden" }))).toEqual({
      ok: false,
      kind: "rejected",
      status: 403,
    });
    expect(await fetchMe(config, "token", answer(401))).toEqual({
      ok: false,
      kind: "rejected",
      status: 401,
    });
  });

  it("strips control characters and drops a link that is not https", async () => {
    const result = await fetchMe(
      config,
      "token",
      answer(402, { message: "Plan\u001b[31m ended\u0007", url: "http://evil.example" }),
    );
    expect(result).toEqual({ ok: false, kind: "plan_required", message: "Plan [31m ended" });
  });
});

describe("starting the board with an inactive plan", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "zelio-plan-"));
    vi.stubEnv("ZELIO_CONFIG_DIR", dir);
    vi.stubEnv("ZELIO_API_URL", "");
    saveCredentials({
      issuer: config.issuer,
      clientId: config.clientId,
      resource: config.resource,
      apiUrl: API,
      accessToken: "access",
      refreshToken: "refresh",
      expiresAt: Date.now() + 3_600_000,
      obtainedAt: new Date().toISOString(),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports the plan instead of sending the person back to the browser login", async () => {
    const state = await checkStoredLogin([], answer(402, { message: "Your beta has ended." }));
    expect(state).toEqual({ kind: "plan_required", message: "Your beta has ended." });
  });

  it("still asks for a login when the API rejects the token itself", async () => {
    expect(await checkStoredLogin([], answer(401))).toEqual({ kind: "login" });
  });

  it("opens the board for an active account or an unreachable API", async () => {
    expect(await checkStoredLogin([], answer(200, { user: { id: "u" }, boards: 1 }))).toEqual({
      kind: "usable",
    });
    const offline = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    expect(await checkStoredLogin([], offline)).toEqual({ kind: "usable" });
  });

  it("whoami prints the plan message, not a token mismatch", async () => {
    vi.stubGlobal("fetch", answer(402, { message: "Your beta has ended." }));
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: string) => errors.push(line));

    expect(await whoamiCommand([])).toBe(1);
    expect(errors.join("")).toContain("Your beta has ended.");
    expect(errors.join("")).not.toMatch(/rejected this session/);
  });
});
