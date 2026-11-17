import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkStoredLogin, fetchMe } from "../src/cloud/command.js";
import { resolveConfig } from "../src/cloud/config.js";
import { saveCredentials } from "../src/cloud/credentials.js";

const API = "http://127.0.0.1:9";
const config = resolveConfig({ issuer: "http://127.0.0.1:8", clientId: "zelio-cli", apiUrl: API });

function answer(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
}

describe("fetchMe", () => {
  it("reads the account and its board count", async () => {
    const result = await fetchMe(config, "token", answer({ user: { id: "u" }, boards: 2 }));
    expect(result).toEqual({ ok: true, me: { user: { id: "u" }, boards: 2 } });
  });

  it("treats an answer that is not an object as unreachable, not as a signed-in account", async () => {
    expect(await fetchMe(config, "token", answer(null))).toEqual({
      ok: false,
      kind: "unreachable",
    });
  });
});

describe("starting the board with a stored login", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "zelio-me-"));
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
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("opens the board when this API accepts the login", async () => {
    expect(await checkStoredLogin([], answer({ user: { id: "u" }, boards: 1 }))).toEqual({
      kind: "usable",
    });
  });
});
