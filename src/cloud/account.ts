import { isExpiring, loadCredentials } from "./credentials.js";

/**
 * The person signed in with `zelio login`, as the board shows them. Every field
 * but the id is optional: a login made before the CLI asked for the `profile`
 * and `email` scopes gets a token the issuer answers with `sub` alone.
 */
export interface CloudAccount {
  id: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
}

/**
 * The account picture the board shows. Only a plain https URL is kept: it is
 * loaded as an image, so nothing that could be a script or a local file gets in.
 */
export function avatarUrlFrom(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2_048) return undefined;
  // eslint-disable-next-line no-control-regex
  if (!value.startsWith("https://") || /[\s\u0000-\u001f\u007f-\u009f]/.test(value))
    return undefined;
  try {
    return new URL(value).href;
  } catch {
    return undefined;
  }
}

/** Issuer text goes into the page as text: no control characters, no essays. */
function plainText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

function emailFrom(value: unknown): string | null {
  const email = plainText(value, 320);
  return email && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

/**
 * Reads the account from the issuer's OIDC userinfo endpoint. The Zelio API's
 * `/v1/me` names the user by id only, so the name, email and picture come from
 * the identity provider that issued the token, the same one the login used.
 * Null when the issuer cannot be reached or does not accept the token.
 */
export async function fetchAccount(
  issuer: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CloudAccount | null> {
  let body: unknown;
  try {
    const response = await fetchImpl(`${issuer.replace(/\/+$/, "")}/oauth2/userinfo`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return null;
    body = await response.json();
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const claims = body as Record<string, unknown>;
  const id = plainText(claims.sub, 200);
  if (!id) return null;
  const given = plainText(claims.given_name, 100);
  const family = plainText(claims.family_name, 100);
  return {
    id,
    name:
      plainText(claims.name, 200) ??
      (given || family ? [given, family].filter(Boolean).join(" ") : null),
    email: emailFrom(claims.email),
    avatarUrl: avatarUrlFrom(claims.picture) ?? null,
  };
}

export interface AccountSourceOptions {
  /** Defaults to the file `zelio login` writes, resolved on every read. */
  credentialsFile?: string;
  fetchImpl?: typeof fetch;
  /** How long one answer is trusted before the issuer is asked again. */
  maxAgeMs?: number;
  now?: () => number;
}

/**
 * The account of whoever is signed in right now, read per call. The credentials
 * file is the source of truth: a logout empties the account at once, and a new
 * login (a new token) is read on the next call instead of the one the board
 * started with. Between those the issuer's answer is reused for `maxAgeMs`.
 *
 * It never refreshes a token itself: the relay does, and two processes spending
 * one rotating refresh token would sign the person out. An expiring token keeps
 * the last answer until the refreshed one lands in the file.
 */
export function createAccountSource({
  credentialsFile,
  fetchImpl = fetch,
  maxAgeMs = 5 * 60_000,
  now = Date.now,
}: AccountSourceOptions = {}): () => Promise<CloudAccount | null> {
  let cached: { key: string; at: number; account: CloudAccount | null } | null = null;
  let pending: { key: string; promise: Promise<CloudAccount | null> } | null = null;

  return async () => {
    const stored = credentialsFile ? loadCredentials(credentialsFile) : loadCredentials();
    if (!stored || !stored.issuer) {
      cached = null;
      return null;
    }
    const key = `${stored.issuer}\n${stored.accessToken}`;
    if (cached?.key === key && now() - cached.at < maxAgeMs) return cached.account;
    if (isExpiring(stored)) return cached?.account ?? null;

    if (pending?.key !== key) {
      const promise = fetchAccount(stored.issuer, stored.accessToken, fetchImpl).then((account) => {
        // A failed read keeps what this login last showed rather than blanking it.
        if (account) cached = { key, at: now(), account };
        else if (cached?.key !== key) cached = null;
        return cached?.key === key ? cached.account : null;
      });
      pending = { key, promise };
      void promise.finally(() => {
        if (pending?.promise === promise) pending = null;
      });
    }
    return pending.promise;
  };
}
