/**
 * Where `zelio login` points. The defaults are the production values; every one
 * can be overridden by a flag or an environment variable so a local stack does
 * not need a code change.
 */

export interface CloudConfig {
  /** The branch Auth URL, e.g. https://ep-x.neonauth.eu-central-1.aws.neon.tech/neondb/auth */
  issuer: string;
  clientId: string;
  /** Only when the registered client is confidential; a public client has none. */
  clientSecret: string | null;
  /** The protected resource the API registered as its audience. */
  resource: string;
  /** Actually reachable; unlike `resource`, this one is dialled. */
  apiUrl: string;
  /** Loopback ports to try, in order. */
  ports: number[];
}

// There is deliberately no default client id: Neon generates it when the client
// is created, so a hardcoded one could never match. `zelio login` fails early
// and says where to find it instead of sending the user to `invalid_client`.
export const DEFAULT_RESOURCE = "https://api.zelio.dev";
/**
 * The product API. A remembered login or config.json still wins; local
 * development is explicit — the zelio-cloud dev wrapper sets ZELIO_API_URL to
 * http://localhost:8787.
 */
export const DEFAULT_API_URL = "https://api.zelio.tenorlabs.dev";
export const DEFAULT_PORTS = [5391, 5392, 5393];

export interface ConfigOverrides {
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
  resource?: string;
  apiUrl?: string;
  ports?: number[];
}

const stripTrailing = (value: string) => value.replace(/\/+$/, "");

export function resolveConfig(
  overrides: ConfigOverrides = {},
  env: NodeJS.ProcessEnv = process.env,
): CloudConfig {
  const issuer = stripTrailing((overrides.issuer ?? env.ZELIO_AUTH_ISSUER ?? "").trim());
  if (!issuer) {
    throw new Error(
      "Set ZELIO_AUTH_ISSUER (or pass --issuer) to the Auth URL of your Neon branch: Neon Console → Auth → Settings.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(issuer);
  } catch {
    throw new Error(`ZELIO_AUTH_ISSUER is not a URL: ${issuer}`);
  }

  // Bearer tokens over plain http would be a mistake anywhere but loopback.
  if (
    parsed.protocol !== "https:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
  ) {
    throw new Error(
      `The auth issuer must use https (http is allowed for localhost only): ${issuer}`,
    );
  }

  const clientId = (overrides.clientId ?? env.ZELIO_CLIENT_ID ?? "").trim();
  if (!clientId) {
    throw new Error(
      "Set ZELIO_CLIENT_ID (or pass --client-id) to the OAuth client id: Neon Console → Auth → OAuth clients.",
    );
  }

  return {
    issuer,
    clientId,
    clientSecret: (overrides.clientSecret ?? env.ZELIO_CLIENT_SECRET ?? "").trim() || null,
    resource: (overrides.resource ?? env.ZELIO_API_RESOURCE ?? DEFAULT_RESOURCE).trim(),
    apiUrl: stripTrailing((overrides.apiUrl ?? env.ZELIO_API_URL ?? DEFAULT_API_URL).trim()),
    ports: overrides.ports ?? DEFAULT_PORTS,
  };
}

/** The `/v1/config` shape this CLI understands. Anything else is a hard error. */
export const CONFIG_SCHEMA_VERSION = 1;

export interface DiscoverOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** A non-empty string, trimmed; null for anything else in untrusted JSON. */
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

async function fetchDiscoveredConfig(
  base: string,
  fetchImpl: typeof fetch,
): Promise<{ issuer: string; clientId: string; resource: string }> {
  const hint = "Pass --api-url or set ZELIO_API_URL to point at the API.";

  let response: Response;
  try {
    response = await fetchImpl(`${base}/v1/config`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw new Error(`Could not reach ${base}/v1/config. Is the API running? ${hint}`);
  }

  if (!response.ok) {
    throw new Error(`The API at ${base} answered ${response.status} for /v1/config. ${hint}`);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`The API at ${base} did not answer /v1/config with JSON. ${hint}`);
  }

  if (!isObject(body)) {
    throw new Error(`The API at ${base} did not answer /v1/config with an object. ${hint}`);
  }

  if (body.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    throw new Error(
      `The API at ${base} speaks config schema ${String(body.schemaVersion)}; ` +
        `this CLI understands ${CONFIG_SCHEMA_VERSION}. Update zelio.`,
    );
  }

  const auth = isObject(body.auth) ? body.auth : null;
  const api = isObject(body.api) ? body.api : null;
  const issuer = text(auth?.issuer);
  const clientId = text(auth?.clientId);
  const resource = text(api?.resource);

  if (!issuer || !clientId || !resource) {
    throw new Error(`The API at ${base} returned an incomplete /v1/config answer. ${hint}`);
  }

  return { issuer, clientId, resource };
}

/**
 * Ask a deployment who it trusts. The answer is public — an issuer, a client id
 * and an audience — so a CLI can be pointed at any API URL without a rebuild or
 * a hardcoded copy of the dev branch's OAuth client.
 */
export async function discoverConfig(
  apiUrl: string,
  options: DiscoverOptions = {},
): Promise<CloudConfig> {
  const env = options.env ?? process.env;
  const base = stripTrailing(apiUrl.trim());
  const discovered = await fetchDiscoveredConfig(base, options.fetchImpl ?? fetch);

  return resolveConfig(
    {
      issuer: discovered.issuer,
      clientId: discovered.clientId,
      resource: discovered.resource,
      apiUrl: base,
    },
    env,
  );
}

/**
 * What `zelio login` uses when it has no flags or environment to go on.
 * Explicit values — flag or environment — always win over discovery; discovery
 * only fills the gaps. When both are already known the API is never contacted,
 * so a fully specified environment still works while the API is down.
 *
 * Discovery fills whichever of the two is missing, from the same API: a client id
 * only makes sense with the issuer that registered it, and a local stack still
 * has one API that knows both.
 */
export async function resolveLoginConfig(
  overrides: ConfigOverrides = {},
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<CloudConfig> {
  const apiUrl = stripTrailing((overrides.apiUrl ?? env.ZELIO_API_URL ?? DEFAULT_API_URL).trim());
  const issuer = (overrides.issuer ?? env.ZELIO_AUTH_ISSUER ?? "").trim();
  const clientId = (overrides.clientId ?? env.ZELIO_CLIENT_ID ?? "").trim();

  if (issuer && clientId) return resolveConfig(overrides, env);

  const discovered = await discoverConfig(apiUrl, { env, fetchImpl });

  return resolveConfig(
    {
      ...overrides,
      issuer: issuer || discovered.issuer,
      clientId: clientId || discovered.clientId,
      resource: (overrides.resource ?? env.ZELIO_API_RESOURCE ?? "").trim() || discovered.resource,
      apiUrl,
    },
    env,
  );
}
