import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkStoredLogin, fetchMe, type MeResult } from "../src/cloud/command.js";
import { resolveConfig } from "../src/cloud/config.js";
import { saveCredentials } from "../src/cloud/credentials.js";

const API = "http://127.0.0.1:9";
const AVATAR = "https://avatars.example/zelio.png";
const config = resolveConfig({ issuer: "http://127.0.0.1:8", clientId: "zelio-cli", apiUrl: API });

function answer(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
}

function avatarOf(result: MeResult): unknown {
  if (!result.ok) throw new Error(`expected a me answer, got ${result.kind}`);
  return result.me.user.avatarUrl;
}

describe("fetchMe and the account picture", () => {
  it("keeps the https avatar URL from /v1/me", async () => {
    const result = await fetchMe(
      config,
      "token",
      answer({ user: { id: "u", avatarUrl: AVATAR }, boards: 1 }),
    );
    expect(avatarOf(result)).toBe(AVATAR);
  });

  it("drops every avatar that is not a plain https image URL", async () => {
    const refused = [
      "http://avatars.example/zelio.png",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "file:///etc/passwd",
      "https://avatars.example/zelio png",
      "https://avatars.example/\u0007.png",
      `https://avatars.example/${"a".repeat(2_100)}`,
      42,
      null,
    ];
    for (const avatarUrl of refused) {
      const result = await fetchMe(
        config,
        "token",
        answer({ user: { id: "u", avatarUrl }, boards: 1 }),
      );
      expect(avatarOf(result), String(avatarUrl)).toBeUndefined();
    }
  });

  it("has no avatar when the answer carries none, and still reads the account", async () => {
    const result = await fetchMe(config, "token", answer({ user: { id: "u" }, boards: 2 }));
    expect(result).toMatchObject({ ok: true, me: { user: { id: "u" }, boards: 2 } });
    expect(avatarOf(result)).toBeUndefined();
  });

  it("treats an answer that is not an object as unreachable, not as a signed-in account", async () => {
    expect(await fetchMe(config, "token", answer(null))).toEqual({
      ok: false,
      kind: "unreachable",
    });
  });
});

describe("starting the board with an account picture", () => {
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

  it("hands the board the picture of the signed-in account", async () => {
    expect(
      await checkStoredLogin([], answer({ user: { id: "u", avatarUrl: AVATAR }, boards: 1 })),
    ).toEqual({ kind: "usable", avatarUrl: AVATAR });
  });

  it("opens the board with no picture when the account has none", async () => {
    const state = await checkStoredLogin([], answer({ user: { id: "u" }, boards: 1 }));
    expect(state).toEqual({ kind: "usable" });
    expect(state).not.toHaveProperty("avatarUrl", AVATAR);
  });
});
