import { DEFAULT_API_URL, type CloudConfig } from "./config.js";
import type { Credentials } from "./credentials.js";

/**
 * The two token grants the CLI needs. Both are form-encoded POSTs to the
 * issuer's `/oauth2/token`; both send `resource`, because a token issued
 * without it is opaque and the API cannot verify it.
 */

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  error?: unknown;
  error_description?: unknown;
}

export interface CodeExchange {
  code: string;
  verifier: string;
  redirectUri: string;
}

export async function exchangeCode(
  config: CloudConfig,
  exchange: CodeExchange,
  fetchImpl: typeof fetch = fetch,
): Promise<Credentials> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: exchange.code,
    code_verifier: exchange.verifier,
    redirect_uri: exchange.redirectUri,
    client_id: config.clientId,
    resource: config.resource,
  });

  const credentials = await tokenRequest(config, body, fetchImpl);
  return { ...credentials, apiUrl: config.apiUrl };
}

export async function refreshCredentials(
  config: CloudConfig,
  credentials: Credentials,
  fetchImpl: typeof fetch = fetch,
): Promise<Credentials> {
  if (!credentials.refreshToken) {
    throw new Error("No refresh token stored. Run `zelio login` again.");
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: credentials.refreshToken,
    client_id: config.clientId,
    resource: config.resource,
  });

  const refreshed = await tokenRequest(config, body, fetchImpl, credentials.refreshToken);
  // A refresh talks to the issuer, not the API, so the API URL can only come
  // from the file it is refreshing. A file written before the field existed
  // stays unknown rather than cementing the default localhost into it.
  const apiUrl =
    credentials.apiUrl ?? (config.apiUrl === DEFAULT_API_URL ? undefined : config.apiUrl);
  return { ...refreshed, apiUrl };
}

async function tokenRequest(
  config: CloudConfig,
  body: URLSearchParams,
  fetchImpl: typeof fetch,
  fallbackRefreshToken: string | null = null,
): Promise<Credentials> {
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
  };

  // A confidential client authenticates with `client_secret_basic`; a public
  // one (the right shape for a CLI you hand to someone) sends nothing.
  if (config.clientSecret) {
    headers.authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
  }

  let response: Response;
  try {
    response = await fetchImpl(`${config.issuer}/oauth2/token`, {
      method: "POST",
      headers,
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (cause) {
    throw new Error(
      `Could not reach the auth server at ${config.issuer}: ${(cause as Error).message}`,
      { cause },
    );
  }

  const payload = (await response.json().catch(() => null)) as TokenResponse | null;

  if (!response.ok || !payload || typeof payload.access_token !== "string") {
    const detail =
      (typeof payload?.error_description === "string" && payload.error_description) ||
      (typeof payload?.error === "string" && payload.error) ||
      `HTTP ${response.status}`;
    throw new Error(`The auth server refused the token request: ${detail}`);
  }

  const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : 3600;

  return {
    issuer: config.issuer,
    clientId: config.clientId,
    resource: config.resource,
    accessToken: payload.access_token,
    // Refresh tokens rotate. Keeping the old one on a malformed response would
    // mean the next refresh fails for good.
    refreshToken:
      typeof payload.refresh_token === "string" ? payload.refresh_token : fallbackRefreshToken,
    expiresAt: Date.now() + expiresIn * 1_000,
    obtainedAt: new Date().toISOString(),
  };
}
