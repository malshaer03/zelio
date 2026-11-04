import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { resolveConfig } from "../src/cloud/config.js";
import {
  clearCredentials,
  defaultCredentialsPath,
  defaultSettingsPath,
  loadCredentials,
  loadSettings,
  rememberApiUrl,
  resolveCredentialsFile,
  saveCredentials,
  type Credentials,
} from "../src/cloud/credentials.js";
import { startLogin } from "../src/cloud/login.js";
import { codeChallenge } from "../src/cloud/pkce.js";
import { refreshCredentials } from "../src/cloud/token.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

function tempCredentials(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-cloud-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "credentials.json");
}

/** Stands in for the issuer's token endpoint. Records every form it receives. */
async function fakeIssuer() {
  const calls: { body: URLSearchParams; authorization: string | null }[] = [];

  const server = createServer((request, response) => {
    if (request.method !== "POST" || !request.url?.endsWith("/oauth2/token")) {
      response.writeHead(404).end();
      return;
    }

    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = new URLSearchParams(Buffer.concat(chunks).toString());
      calls.push({ body, authorization: request.headers.authorization ?? null });
      const rotating = body.get("grant_type") === "refresh_token";

      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          access_token: `access-${calls.length}`,
          refresh_token: rotating ? "refresh-2" : "refresh-1",
          expires_in: 3600,
          token_type: "Bearer",
        }),
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );

  return { url: `http://127.0.0.1:${port}`, calls };
}

describe("pkce", () => {
  it("matches the RFC 7636 S256 example", () => {
    expect(codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
});

describe("cloud config", () => {
  it("requires an issuer", () => {
    expect(() => resolveConfig({}, {})).toThrow(/ZELIO_AUTH_ISSUER/);
  });

  it("requires a client id", () => {
    expect(() => resolveConfig({ issuer: "https://issuer.test/neondb/auth" }, {})).toThrow(
      /ZELIO_CLIENT_ID/,
    );
  });

  it("refuses plain http away from loopback", () => {
    expect(() => resolveConfig({ issuer: "http://example.com/neondb/auth" })).toThrow(/https/);
  });
});

describe("credentials", () => {
  it("round-trips through a 0600 file", () => {
    const file = tempCredentials();
    const credentials: Credentials = {
      issuer: "https://issuer.test/neondb/auth",
      clientId: "zelio-cli",
      resource: "https://api.zelio.dev",
      apiUrl: "https://api.zelio.test",
      accessToken: "access",
      refreshToken: "refresh",
      expiresAt: Date.now() + 3_600_000,
      obtainedAt: new Date(0).toISOString(),
    };

    saveCredentials(credentials, file);

    expect(loadCredentials(file)).toEqual(credentials);
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }

    expect(clearCredentials(file)).toBe(true);
    expect(loadCredentials(file)).toBeNull();
  });

  it("loads a file written before the API URL was stored", () => {
    const file = tempCredentials();
    writeFileSync(
      file,
      JSON.stringify({
        issuer: "https://issuer.test/neondb/auth",
        clientId: "zelio-cli",
        resource: "https://api.zelio.dev",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 3_600_000,
        obtainedAt: new Date(0).toISOString(),
      }),
      { mode: 0o600 },
    );

    expect(loadCredentials(file)?.apiUrl).toBeUndefined();
  });
});

describe("credential paths", () => {
  const home = "/home/zelio";

  it("uses the platform config directory", () => {
    expect(defaultCredentialsPath({}, "linux", home)).toBe(
      join(home, ".config", "zelio", "credentials.json"),
    );
    expect(defaultCredentialsPath({}, "darwin", home)).toBe(
      join(home, "Library", "Application Support", "zelio", "credentials.json"),
    );
    expect(defaultCredentialsPath({ APPDATA: "/appdata" }, "win32", home)).toBe(
      join("/appdata", "zelio", "credentials.json"),
    );
  });

  it("falls back to the roaming folder when Windows has no APPDATA", () => {
    expect(defaultCredentialsPath({}, "win32", home)).toBe(
      join(home, "AppData", "Roaming", "zelio", "credentials.json"),
    );
  });

  it("lets XDG_CONFIG_HOME and ZELIO_CONFIG_DIR override the platform", () => {
    expect(defaultCredentialsPath({ XDG_CONFIG_HOME: "/xdg" }, "darwin", home)).toBe(
      join("/xdg", "zelio", "credentials.json"),
    );
    expect(defaultCredentialsPath({ ZELIO_CONFIG_DIR: "/cfg" }, "win32", home)).toBe(
      join("/cfg", "credentials.json"),
    );
  });

  it("moves a login written at the old path onto the platform path", () => {
    const root = mkdtempSync(join(tmpdir(), "zelio-home-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const legacy = join(root, ".config", "zelio", "credentials.json");
    mkdirSync(dirname(legacy), { recursive: true });
    writeFileSync(legacy, "{}", { mode: 0o600 });

    const resolved = resolveCredentialsFile({}, "darwin", root);

    expect(resolved).toBe(
      join(root, "Library", "Application Support", "zelio", "credentials.json"),
    );
    expect(existsSync(resolved)).toBe(true);
    expect(existsSync(legacy)).toBe(false);
  });

  it("does not pull a legacy login into an explicit config directory", () => {
    const root = mkdtempSync(join(tmpdir(), "zelio-home-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const legacy = join(root, ".config", "zelio", "credentials.json");
    mkdirSync(dirname(legacy), { recursive: true });
    writeFileSync(legacy, "{}", { mode: 0o600 });

    const resolved = resolveCredentialsFile(
      { ZELIO_CONFIG_DIR: join(root, "custom") },
      "darwin",
      root,
    );

    expect(resolved).toBe(join(root, "custom", "credentials.json"));
    expect(existsSync(legacy)).toBe(true);
  });
});

describe("cloud settings", () => {
  it("lives beside the credentials on every platform", () => {
    expect(defaultSettingsPath({ ZELIO_CONFIG_DIR: "/cfg" }, "darwin", "/home/z")).toBe(
      join("/cfg", "config.json"),
    );
    expect(defaultSettingsPath({}, "darwin", "/home/z")).toBe(
      join("/home/z", "Library", "Application Support", "zelio", "config.json"),
    );
  });

  it("remembers the API across logout", () => {
    const root = mkdtempSync(join(tmpdir(), "zelio-settings-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const credentialsFile = join(root, "credentials.json");
    const settingsFile = join(root, "config.json");

    saveCredentials(
      {
        issuer: "https://issuer.test/neondb/auth",
        clientId: "zelio-cli",
        resource: "https://api.zelio.dev",
        apiUrl: "https://api.zelio.test",
        accessToken: "access",
        refreshToken: null,
        expiresAt: Date.now() + 3_600_000,
        obtainedAt: new Date(0).toISOString(),
      },
      credentialsFile,
    );
    rememberApiUrl("https://api.zelio.test/", settingsFile);

    expect(loadSettings(settingsFile).apiUrl).toBe("https://api.zelio.test");

    expect(clearCredentials(credentialsFile)).toBe(true);
    expect(loadSettings(settingsFile).apiUrl).toBe("https://api.zelio.test");
  });
});

describe("loopback login", () => {
  it("exchanges the code and stores the tokens", async () => {
    const issuer = await fakeIssuer();
    const file = tempCredentials();
    const config = resolveConfig({ issuer: issuer.url, clientId: "zelio-cli" });

    const session = await startLogin(config, {
      ports: [0],
      credentialsFile: file,
      openBrowser: () => {},
    });
    cleanups.push(() => session.close());

    const response = await fetch(
      `http://127.0.0.1:${session.port}/callback?code=code-1&state=${session.state}`,
    );
    expect(response.status).toBe(200);

    const credentials = await session.result;
    expect(credentials.accessToken).toBe("access-1");
    expect(credentials.refreshToken).toBe("refresh-1");

    const sent = issuer.calls[0];
    expect(sent?.body.get("grant_type")).toBe("authorization_code");
    expect(sent?.body.get("code")).toBe("code-1");
    expect(sent?.body.get("client_id")).toBe("zelio-cli");
    expect(sent?.body.get("resource")).toBe("https://api.zelio.dev");
    expect(sent?.body.get("code_verifier")).toHaveLength(64);
    expect(sent?.authorization).toBeNull();

    expect(loadCredentials(file)?.refreshToken).toBe("refresh-1");
    expect(loadCredentials(file)?.apiUrl).toBe(config.apiUrl);
  });

  it("sends the browser to the board after a successful callback", async () => {
    const issuer = await fakeIssuer();
    const file = tempCredentials();
    const config = resolveConfig({ issuer: issuer.url, clientId: "zelio-cli" });
    const boardUrl = "http://127.0.0.1:7400/?t=board-token";

    const session = await startLogin(config, {
      ports: [0],
      credentialsFile: file,
      openBrowser: () => {},
      returnTo: boardUrl,
    });
    cleanups.push(() => session.close());

    const response = await fetch(
      `http://127.0.0.1:${session.port}/callback?code=code-1&state=${session.state}`,
      { redirect: "manual" },
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(boardUrl);
    await session.result;
  });

  it("does not save or redirect a session the API rejects", async () => {
    const issuer = await fakeIssuer();
    const file = tempCredentials();
    const config = resolveConfig({ issuer: issuer.url, clientId: "zelio-cli" });

    const session = await startLogin(config, {
      ports: [0],
      credentialsFile: file,
      openBrowser: () => {},
      returnTo: "http://127.0.0.1:7400/?t=board-token",
      validate: async () => {
        throw new Error("rejected by the API");
      },
    });
    cleanups.push(() => session.close());

    const rejected = expect(session.result).rejects.toThrow(/rejected by the API/);
    const response = await fetch(
      `http://127.0.0.1:${session.port}/callback?code=code-1&state=${session.state}`,
      { redirect: "manual" },
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("location")).toBeNull();
    await rejected;
    expect(loadCredentials(file)).toBeNull();
  });

  it("discards a callback whose state does not match", async () => {
    const issuer = await fakeIssuer();
    const file = tempCredentials();
    const config = resolveConfig({ issuer: issuer.url, clientId: "zelio-cli" });

    const session = await startLogin(config, {
      ports: [0],
      credentialsFile: file,
      openBrowser: () => {},
    });
    cleanups.push(() => session.close());

    const rejected = expect(session.result).rejects.toThrow(/state/);
    const response = await fetch(
      `http://127.0.0.1:${session.port}/callback?code=code-1&state=wrong`,
    );

    expect(response.status).toBe(400);
    await rejected;
    expect(loadCredentials(file)).toBeNull();
    expect(issuer.calls).toHaveLength(0);
  });

  it("reports a cancelled authorization", async () => {
    const issuer = await fakeIssuer();
    const file = tempCredentials();
    const config = resolveConfig({ issuer: issuer.url, clientId: "zelio-cli" });

    const session = await startLogin(config, {
      ports: [0],
      credentialsFile: file,
      openBrowser: () => {},
    });
    cleanups.push(() => session.close());

    const rejected = expect(session.result).rejects.toThrow(/access_denied/);
    const response = await fetch(
      `http://127.0.0.1:${session.port}/callback?error=access_denied&state=${session.state}`,
    );

    expect(response.status).toBe(400);
    await rejected;
  });
});

describe("confidential clients", () => {
  it("uses basic auth when a client secret is configured", async () => {
    const issuer = await fakeIssuer();
    const config = resolveConfig({
      issuer: issuer.url,
      clientId: "confidential",
      clientSecret: "s3cret",
    });

    await refreshCredentials(config, {
      issuer: config.issuer,
      clientId: config.clientId,
      resource: config.resource,
      accessToken: "stale",
      refreshToken: "refresh-1",
      expiresAt: 0,
      obtainedAt: new Date(0).toISOString(),
    });

    expect(issuer.calls[0]?.authorization).toBe(
      `Basic ${Buffer.from("confidential:s3cret").toString("base64")}`,
    );
  });
});

describe("refresh", () => {
  it("rotates the refresh token", async () => {
    const issuer = await fakeIssuer();
    const config = resolveConfig({ issuer: issuer.url, clientId: "zelio-cli" });

    const refreshed = await refreshCredentials(config, {
      issuer: config.issuer,
      clientId: config.clientId,
      resource: config.resource,
      apiUrl: "https://api.zelio.test",
      accessToken: "stale",
      refreshToken: "refresh-1",
      expiresAt: 0,
      obtainedAt: new Date(0).toISOString(),
    });

    expect(refreshed.accessToken).toBe("access-1");
    expect(refreshed.refreshToken).toBe("refresh-2");
    expect(refreshed.apiUrl).toBe("https://api.zelio.test");
    expect(issuer.calls[0]?.body.get("grant_type")).toBe("refresh_token");
    expect(issuer.calls[0]?.body.get("refresh_token")).toBe("refresh-1");
  });

  it("records the API a refresh used when the file predates the field", async () => {
    const issuer = await fakeIssuer();
    const config = resolveConfig({ issuer: issuer.url, clientId: "zelio-cli" });

    const refreshed = await refreshCredentials(config, {
      issuer: config.issuer,
      clientId: config.clientId,
      resource: config.resource,
      accessToken: "stale",
      refreshToken: "refresh-1",
      expiresAt: 0,
      obtainedAt: new Date(0).toISOString(),
    });

    expect(refreshed.apiUrl).toBe(config.apiUrl);
  });
});
