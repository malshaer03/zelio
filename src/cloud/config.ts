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

// There is deliberately no default: Neon generates the id when the client is
// created, so a hardcoded one could never match. `zelio login` fails early and
// says where to find it instead of sending the user to `invalid_client`.
export const DEFAULT_RESOURCE = "https://api.zelio.dev";
export const DEFAULT_API_URL = "http://localhost:8787";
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
