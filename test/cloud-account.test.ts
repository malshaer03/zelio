import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAccountSource, fetchAccount } from "../src/cloud/account.js";
import { resolveConfig } from "../src/cloud/config.js";
import { clearCredentials, saveCredentials } from "../src/cloud/credentials.js";
import { startLogin } from "../src/cloud/login.js";

const ISSUER = "http://127.0.0.1:8/auth";
const AVATAR = "https://avatars.example/zelio.png";

/** Stands in for the issuer's userinfo endpoint, answering per access token. */
function userinfo(byToken: Record<string, unknown>) {
  const calls: { url: string; authorization: string | null }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ url: String(input), authorization });
    const token = authorization?.replace(/^Bearer /, "") ?? "";
    if (!(token in byToken)) return new Response("", { status: 401 });
    return new Response(JSON.stringify(byToken[token]), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("fetchAccount reads the issuer's userinfo", () => {
  it("returns the name, email and picture of the token's user", async () => {
    const { fetchImpl, calls } = userinfo({
      access: { sub: "user-1", name: "Test Person", email: "person@example.test", picture: AVATAR },
    });
    expect(await fetchAccount(ISSUER, "access", fetchImpl)).toEqual({
      id: "user-1",
      name: "Test Person",
      email: "person@example.test",
      avatarUrl: AVATAR,
    });
    expect(calls).toEqual([{ url: `${ISSUER}/oauth2/userinfo`, authorization: "Bearer access" }]);
  });

  it("builds a name from given and family names when there is no name claim", async () => {
    const { fetchImpl } = userinfo({
      access: { sub: "u", given_name: "Test", family_name: "Person" },
    });
    expect(await fetchAccount(ISSUER, "access", fetchImpl)).toMatchObject({ name: "Test Person" });
  });

  it("keeps the account but nulls every claim a login without profile scope lacks", async () => {
    const { fetchImpl } = userinfo({ access: { sub: "u" } });
    expect(await fetchAccount(ISSUER, "access", fetchImpl)).toEqual({
      id: "u",
      name: null,
      email: null,
      avatarUrl: null,
    });
  });

  it("drops every picture that is not a plain https image URL", async () => {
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
    for (const picture of refused) {
      const { fetchImpl } = userinfo({ access: { sub: "u", picture } });
      const account = await fetchAccount(ISSUER, "access", fetchImpl);
      expect(account?.avatarUrl, String(picture)).toBeNull();
    }
  });

  it("is null when the issuer refuses the token or answers without a subject", async () => {
    expect(await fetchAccount(ISSUER, "other", userinfo({}).fetchImpl)).toBeNull();
    expect(
      await fetchAccount(ISSUER, "access", userinfo({ access: { name: "x" } }).fetchImpl),
    ).toBeNull();
    expect(await fetchAccount(ISSUER, "access", userinfo({ access: null }).fetchImpl)).toBeNull();
  });
});

describe("the account source follows the credentials file", () => {
  let dir: string;
  let file: string;
  let clock: number;

  function signIn(accessToken: string) {
    saveCredentials(
      {
        issuer: ISSUER,
        clientId: "zelio-cli",
        resource: "http://127.0.0.1:9",
        apiUrl: "http://127.0.0.1:9",
        accessToken,
        refreshToken: `refresh-${accessToken}`,
        expiresAt: Date.now() + 3_600_000,
        obtainedAt: new Date().toISOString(),
      },
      file,
    );
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "zelio-account-"));
    file = join(dir, "credentials.json");
    clock = 0;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const people = {
    first: { sub: "user-1", name: "First Person", email: "first@example.test", picture: AVATAR },
    second: { sub: "user-2", name: "Second Person", email: "second@example.test" },
  };

  it("is null while signed out", async () => {
    const { fetchImpl, calls } = userinfo(people);
    const current = createAccountSource({ credentialsFile: file, fetchImpl });
    expect(await current()).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("reuses one answer, then shows a new login and a logout on the next read", async () => {
    const { fetchImpl, calls } = userinfo(people);
    const current = createAccountSource({
      credentialsFile: file,
      fetchImpl,
      maxAgeMs: 60_000,
      now: () => clock,
    });

    signIn("first");
    expect(await current()).toMatchObject({ name: "First Person", avatarUrl: AVATAR });
    expect(await current()).toMatchObject({ name: "First Person" });
    expect(calls).toHaveLength(1);

    signIn("second");
    expect(await current()).toMatchObject({ name: "Second Person", avatarUrl: null });
    expect(calls).toHaveLength(2);

    clearCredentials(file);
    expect(await current()).toBeNull();
  });

  it("asks the issuer again once the answer is older than its max age", async () => {
    const { fetchImpl, calls } = userinfo(people);
    const current = createAccountSource({
      credentialsFile: file,
      fetchImpl,
      maxAgeMs: 60_000,
      now: () => clock,
    });
    signIn("first");
    await current();
    clock += 60_001;
    await current();
    expect(calls).toHaveLength(2);
  });

  it("keeps the last answer for the same login when the issuer cannot be reached", async () => {
    let up = true;
    const { fetchImpl } = userinfo(people);
    const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!up) throw new TypeError("fetch failed");
      return fetchImpl(input, init);
    }) as typeof fetch;
    const current = createAccountSource({
      credentialsFile: file,
      fetchImpl: flaky,
      maxAgeMs: 1,
      now: () => clock,
    });
    signIn("first");
    await current();
    up = false;
    clock += 10;
    expect(await current()).toMatchObject({ name: "First Person" });
  });
});

describe("zelio login", () => {
  it("asks the issuer for the profile and email scopes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zelio-scope-"));
    vi.stubEnv("ZELIO_CONFIG_DIR", dir);
    try {
      const config = resolveConfig({
        issuer: ISSUER,
        clientId: "zelio-cli",
        apiUrl: "http://127.0.0.1:9",
      });
      const session = await startLogin(config, {
        ports: [0],
        credentialsFile: join(dir, "credentials.json"),
        openBrowser: () => {},
      });
      session.result.catch(() => {});
      await session.close();
      const scopes = new URL(session.url).searchParams.get("scope")?.split(" ");
      expect(scopes).toEqual(
        expect.arrayContaining(["openid", "profile", "email", "offline_access"]),
      );
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
