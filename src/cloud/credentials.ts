import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

/** What earlier builds used on every platform: `<XDG or ~/.config>/zelio`. */
function legacyCredentialsPath(env: NodeJS.ProcessEnv, home: string): string {
  const base = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return join(base, "zelio", "credentials.json");
}

/**
 * The platform default, plus two explicit overrides:
 *
 * - `ZELIO_CONFIG_DIR` isolates a login (dev vs prod, or a test) and skips the
 *   legacy migration below, because an explicit location is not a home default.
 * - `XDG_CONFIG_HOME` is honored on every platform, including macOS, so the
 *   habit and the documented workaround keep working.
 *
 * Windows uses APPDATA, macOS uses Application Support, everything else uses
 * the XDG default.
 */
export function defaultCredentialsPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const override = env.ZELIO_CONFIG_DIR?.trim();
  if (override) return join(override, "credentials.json");

  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return join(xdg, "zelio", "credentials.json");

  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || join(home, "AppData", "Roaming");
    return join(appData, "zelio", "credentials.json");
  }

  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "zelio", "credentials.json");
  }

  return join(home, ".config", "zelio", "credentials.json");
}

/**
 * The file to read. A login written by an older build (always `~/.config`) is
 * moved to the platform default once, so upgrading does not silently sign
 * everyone out. If the move fails, the old file still works for this run.
 */
export function resolveCredentialsFile(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const preferred = defaultCredentialsPath(env, platform, home);
  if (existsSync(preferred)) return preferred;

  // An explicit directory is an isolated login, not the default home.
  if (env.ZELIO_CONFIG_DIR?.trim()) return preferred;

  const legacy = legacyCredentialsPath(env, home);
  if (legacy === preferred || !existsSync(legacy)) return preferred;

  try {
    mkdirSync(dirname(preferred), { recursive: true, mode: 0o700 });
    renameSync(legacy, preferred);
    return preferred;
  } catch {
    return legacy;
  }
}

export function loadCredentials(file: string = resolveCredentialsFile()): Credentials | null {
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
  writePrivateJson(file, credentials);
}

export function clearCredentials(file: string = resolveCredentialsFile()): boolean {
  try {
    rmSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Settings survive `logout`: they say which API this CLI is pointed at, which
 * is not a secret and not part of being signed in. Without it, a fresh start
 * after logout has no idea that this machine was using the production API and
 * falls back to localhost.
 */
export interface CloudSettings {
  apiUrl?: string;
}

export function defaultSettingsPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  return join(dirname(defaultCredentialsPath(env, platform, home)), "config.json");
}

export function loadSettings(file: string = defaultSettingsPath()): CloudSettings {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object") return {};
    const record = raw as Record<string, unknown>;
    const apiUrl =
      typeof record.apiUrl === "string" && record.apiUrl.trim()
        ? record.apiUrl.trim().replace(/\/+$/, "")
        : undefined;
    return { apiUrl };
  } catch {
    return {};
  }
}

/** Remember the API without rewriting the file on every start. */
export function rememberApiUrl(apiUrl: string, file: string = defaultSettingsPath()): void {
  const normalized = apiUrl.trim().replace(/\/+$/, "");
  if (!normalized || loadSettings(file).apiUrl === normalized) return;
  writePrivateJson(file, { apiUrl: normalized });
}

function writePrivateJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });

  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  chmodSync(file, 0o600);
}

/** Treat a token expiring within a minute as already gone. */
export function isExpiring(credentials: Credentials, skewMs = 60_000): boolean {
  return credentials.expiresAt - Date.now() < skewMs;
}
