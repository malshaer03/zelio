import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_PORTS, discoverConfig, resolveLoginConfig } from "../src/cloud/config.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const publicConfig = {
  schemaVersion: 1,
  auth: {
    issuer: "https://ep-dev.neonauth.test/neondb/auth",
    clientId: "zelio-cli-dev",
  },
  api: { resource: "https://api.dev.zelio.test" },
  features: { mobile: true },
};

/** Stands in for the API's GET /v1/config. Counts the calls it receives. */
async function fakeConfig(payload: unknown = publicConfig, status = 200) {
  let hits = 0;

  const server = createServer((request, response) => {
    hits += 1;
    if (request.url !== "/v1/config") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(payload));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );

  return { url: `http://127.0.0.1:${port}`, hits: () => hits };
}

/** A port that was bound a moment ago and is now refused, for the offline case. */
async function closedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

describe("config discovery", () => {
  it("builds a CloudConfig from the public answer", async () => {
    const api = await fakeConfig();

    await expect(discoverConfig(api.url, { env: {} })).resolves.toEqual({
      issuer: publicConfig.auth.issuer,
      clientId: publicConfig.auth.clientId,
      clientSecret: null,
      resource: publicConfig.api.resource,
      apiUrl: api.url,
      ports: DEFAULT_PORTS,
    });
  });

  it("carries the dev client secret from the environment", async () => {
    const api = await fakeConfig();

    const config = await discoverConfig(api.url, { env: { ZELIO_CLIENT_SECRET: "s3cret" } });
    expect(config.clientSecret).toBe("s3cret");
  });

  it("explains an unreachable API instead of just failing", async () => {
    const error = await discoverConfig(await closedPortUrl(), { env: {} }).catch(
      (caught: Error) => caught,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/Could not reach .*\/v1\/config/);
    expect((error as Error).message).toMatch(/ZELIO_AUTH_ISSUER/);
  });

  it("reports a refused config route", async () => {
    const api = await fakeConfig({ error: "CLI sign-in is not configured" }, 503);

    await expect(discoverConfig(api.url, { env: {} })).rejects.toThrow(/answered 503/);
  });

  it("refuses a schema it does not understand", async () => {
    const api = await fakeConfig({ ...publicConfig, schemaVersion: 2 });

    await expect(discoverConfig(api.url, { env: {} })).rejects.toThrow(/schema 2/);
  });

  it("refuses a half-filled answer", async () => {
    const api = await fakeConfig({
      ...publicConfig,
      auth: { issuer: publicConfig.auth.issuer },
    });

    await expect(discoverConfig(api.url, { env: {} })).rejects.toThrow(/incomplete/);
  });
});

describe("login configuration", () => {
  it("discovers both values when the environment has neither", async () => {
    const api = await fakeConfig();

    const config = await resolveLoginConfig({}, { ZELIO_API_URL: api.url });

    expect(config).toMatchObject({
      issuer: publicConfig.auth.issuer,
      clientId: publicConfig.auth.clientId,
      resource: publicConfig.api.resource,
      apiUrl: api.url,
    });
    expect(api.hits()).toBe(1);
  });

  it("keeps explicit environment values and never calls the API", async () => {
    const api = await fakeConfig();

    const config = await resolveLoginConfig(
      {},
      {
        ZELIO_API_URL: api.url,
        ZELIO_AUTH_ISSUER: "https://explicit.test/neondb/auth",
        ZELIO_CLIENT_ID: "explicit-client",
        ZELIO_API_RESOURCE: "https://api.explicit.test",
      },
    );

    expect(config).toMatchObject({
      issuer: "https://explicit.test/neondb/auth",
      clientId: "explicit-client",
      resource: "https://api.explicit.test",
    });
    expect(api.hits()).toBe(0);
  });

  it("lets a flag override discovery", async () => {
    const api = await fakeConfig();

    const config = await resolveLoginConfig(
      { issuer: "https://flag.test/neondb/auth", clientId: "flag-client" },
      { ZELIO_API_URL: api.url },
    );

    expect(config).toMatchObject({
      issuer: "https://flag.test/neondb/auth",
      clientId: "flag-client",
    });
    expect(api.hits()).toBe(0);
  });

  it("fills only the missing half from the API", async () => {
    const api = await fakeConfig();

    const config = await resolveLoginConfig(
      {},
      { ZELIO_API_URL: api.url, ZELIO_AUTH_ISSUER: "https://explicit.test/neondb/auth" },
    );

    expect(config.issuer).toBe("https://explicit.test/neondb/auth");
    expect(config.clientId).toBe(publicConfig.auth.clientId);
    expect(api.hits()).toBe(1);
  });
});
