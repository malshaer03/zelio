import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Credentials live outside the repo, because a board is a directory and a
 * login is a person. Mode 0600 and an atomic rename: a crash mid-refresh must
 * not leave a half-written file behind.
 */

export interface Credentials {
  issuer: string;
  clientId: string;
  resource: string;
  /**
   * The API this login came from. Optional because files written before the CLI
   * remembered it exist; those fall back to ZELIO_API_URL or the documented
   * local API. Without it, `whoami` after a prod login silently talks to
   * localhost.
   */
  apiUrl?: string;
  accessToken: string;
  refreshToken: string | null;
  /** Epoch milliseconds. */
  expiresAt: number;
  obtainedAt: string;
}

export function defaultCredentialsPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  return join(base, "zelio", "credentials.json");
}

export function loadCredentials(file: string = defaultCredentialsPath()): Credentials | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }

  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const accessToken = record.accessToken;
  if (typeof accessToken !== "string" || accessToken.length === 0) return null;

  return {
    issuer: typeof record.issuer === "string" ? record.issuer : "",
    clientId: typeof record.clientId === "string" ? record.clientId : "",
    resource: typeof record.resource === "string" ? record.resource : "",
    apiUrl:
      typeof record.apiUrl === "string" && record.apiUrl.trim() ? record.apiUrl.trim() : undefined,
    accessToken,
    refreshToken: typeof record.refreshToken === "string" ? record.refreshToken : null,
    expiresAt: typeof record.expiresAt === "number" ? record.expiresAt : 0,
    obtainedAt: typeof record.obtainedAt === "string" ? record.obtainedAt : "",
  };
}

export function saveCredentials(
  credentials: Credentials,
  file: string = defaultCredentialsPath(),
): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });

  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  chmodSync(file, 0o600);
}

export function clearCredentials(file: string = defaultCredentialsPath()): boolean {
  try {
    rmSync(file);
    return true;
  } catch {
    return false;
  }
}

/** Treat a token expiring within a minute as already gone. */
export function isExpiring(credentials: Credentials, skewMs = 60_000): boolean {
  return credentials.expiresAt - Date.now() < skewMs;
}
