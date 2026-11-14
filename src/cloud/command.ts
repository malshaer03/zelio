import type { CloudConfig, ConfigOverrides } from "./config.js";
import { resolveConfig, resolveLoginConfig } from "./config.js";
import {
  clearCredentials,
  defaultCredentialsPath,
  isExpiring,
  loadCredentials,
  loadSettings,
  rememberApiUrl,
  saveCredentials,
  type Credentials,
} from "./credentials.js";
import { startLogin } from "./login.js";
import { refreshCredentials } from "./token.js";

export interface CommandDeps {
  openBrowser?: (url: string) => void;
  /** The board URL the login tab should land on, when login was part of start. */
  returnTo?: string;
}

/** `--flag value`, or undefined when the value is missing or itself a flag. */
function flagValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function overrides(argv: string[], base: ConfigOverrides = {}): ConfigOverrides {
  return {
    issuer: flagValue(argv, "--issuer") ?? base.issuer,
    clientId: flagValue(argv, "--client-id") ?? base.clientId,
    resource: flagValue(argv, "--resource") ?? base.resource,
    apiUrl: flagValue(argv, "--api-url") ?? base.apiUrl,
    ports: base.ports,
  };
}

interface Me {
  user: { id: string; avatarUrl?: string };
  boards: number;
}

/**
 * A missing answer and a rejected answer are different problems with different
 * fixes: "is the API running" versus "this token belongs to another API".
 */
export type MeResult =
  | { ok: true; me: Me }
  | { ok: false; kind: "unreachable" }
  | { ok: false; kind: "rejected"; status: number }
  | { ok: false; kind: "plan_required"; message: string };

/**
 * What the API says when the login is fine but the account's plan is not: a
 * 402, or a 403 whose body carries `code: "plan_required"`. Installed CLIs
 * cannot be updated, so this contract ships before anything enforces it; the
 * server can then end a plan without the client mistaking it for a bad token
 * and sending the person round the browser login forever.
 */
export const PLAN_REQUIRED_CODE = "plan_required";

const DEFAULT_PLAN_MESSAGE =
  "This account does not have an active Zelio plan, so the board will not open.";

/** Server text goes to a terminal: no control characters, no essays. */
function terminalSafe(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return cleaned ? cleaned.slice(0, max) : undefined;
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

async function planRequired(response: Response): Promise<string | undefined> {
  if (response.status !== 402 && response.status !== 403) return undefined;
  let body: { code?: unknown; message?: unknown; url?: unknown } = {};
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === "object") body = parsed as typeof body;
  } catch {
    // A 402 needs no body; a 403 without the code is an ordinary rejection.
  }
  if (response.status === 403 && body.code !== PLAN_REQUIRED_CODE) return undefined;
  const message = terminalSafe(body.message, 400) ?? DEFAULT_PLAN_MESSAGE;
  const url = terminalSafe(body.url, 200);
  return url?.startsWith("https://") ? `${message}\n  ${url}` : message;
}

export async function fetchMe(
  config: CloudConfig,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MeResult> {
  let response: Response;
  try {
    response = await fetchImpl(`${config.apiUrl}/v1/me`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    return { ok: false, kind: "unreachable" };
  }
  if (!response.ok) {
    const message = await planRequired(response);
    if (message !== undefined) return { ok: false, kind: "plan_required", message };
    return { ok: false, kind: "rejected", status: response.status };
  }
  try {
    const body = (await response.json()) as Me;
    const avatarUrl = avatarUrlFrom(body.user?.avatarUrl);
    return { ok: true, me: { ...body, user: { ...body.user, avatarUrl } } };
  } catch {
    return { ok: false, kind: "unreachable" };
  }
}

/** One sentence for "the token and the API URL disagree", used by login/whoami. */
function rejectedMessage(config: CloudConfig, status: number): string {
  return (
    `${config.apiUrl} rejected this session (${status}). It was issued by ` +
    `${new URL(config.issuer).host} for ${config.resource}.`
  );
}

export async function accessTokenFor(
  config: CloudConfig,
  credentials: Credentials,
  fetchImpl: typeof fetch = fetch,
  credentialsFile: string = defaultCredentialsPath(),
): Promise<Credentials> {
  if (!isExpiring(credentials)) return credentials;
  const refreshed = await refreshCredentials(config, credentials, fetchImpl);
  saveCredentials(refreshed, credentialsFile);
  return refreshed;
}

export type StoredLogin =
  | { kind: "usable"; avatarUrl?: string }
  | { kind: "login" }
  | { kind: "plan_required"; message: string };

/**
 * What `zelio` should do at start with the login on disk. A credentials file is
 * not the same as a working login: the token may be expired, or issued for a
 * different API than the one this run points at. Refresh an expiring token now;
 * when that fails the caller runs the login flow instead of opening a panel
 * that cannot talk to the cloud. A plan the API refuses is not a bad login:
 * another browser trip would end in the same answer, so it is reported instead.
 */
export async function checkStoredLogin(
  argv: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<StoredLogin> {
  const stored = loadCredentials();
  if (!stored) return { kind: "login" };

  // Carry an existing login's API into settings so it outlives `logout`.
  if (stored.apiUrl) rememberApiUrl(stored.apiUrl);

  const wanted = (flagValue(argv, "--api-url") ?? process.env.ZELIO_API_URL)?.trim();

  // A login belongs to one API. Pointing the board elsewhere is a new login,
  // not a board that silently mints against the wrong audience.
  if (stored.apiUrl && wanted && stored.apiUrl.replace(/\/+$/, "") !== wanted.replace(/\/+$/, "")) {
    return { kind: "login" };
  }

  try {
    const config = resolveConfig({
      issuer: stored.issuer,
      clientId: stored.clientId,
      resource: stored.resource,
      apiUrl: stored.apiUrl,
    });
    rememberApiUrl(config.apiUrl);
    const credentials = await accessTokenFor(config, stored, fetchImpl);
    // A valid token can still belong to another deployment: ask this API. An
    // unreachable API is not a bad login — the local board stays usable.
    const result = await fetchMe(config, credentials.accessToken, fetchImpl);
    if (result.ok) return { kind: "usable", avatarUrl: result.me.user.avatarUrl };
    if (result.kind === "unreachable") return { kind: "usable" };
    if (result.kind === "plan_required") return { kind: "plan_required", message: result.message };
    return { kind: "login" };
  } catch {
    return { kind: "login" };
  }
}

export async function loginCommand(argv: string[], deps: CommandDeps = {}): Promise<number> {
  const noOpen = argv.includes("--no-open");

  let config: CloudConfig;
  try {
    // No --issuer / --client-id: ask the API where its users sign in. A
    // re-login against a stored session defaults to that session's API unless
    // the shell explicitly points somewhere else.
    const loginOverrides = overrides(argv);
    if (!loginOverrides.apiUrl && !process.env.ZELIO_API_URL?.trim()) {
      // The last login remembers its API; a settings file outlives logout.
      loginOverrides.apiUrl = loadCredentials()?.apiUrl ?? loadSettings().apiUrl;
    }
    config = await resolveLoginConfig(loginOverrides);
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n`);
    return 1;
  }

  console.log(`\n  Signing in to ${new URL(config.issuer).host}\n`);
  // Remember the target even if the browser is closed or the API rejects the
  // token: the next attempt should retry this deployment, not localhost.
  rememberApiUrl(config.apiUrl);

  let session;
  try {
    session = await startLogin(config, {
      openBrowser: noOpen ? undefined : deps.openBrowser,
      returnTo: deps.returnTo,
      validate: async (credentials) => {
        const result = await fetchMe(config, credentials.accessToken);
        if (!result.ok && result.kind === "rejected") {
          throw new Error(rejectedMessage(config, result.status));
        }
      },
    });
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n`);
    return 1;
  }

  console.log(noOpen ? "  Open this URL to continue:\n" : "  If the browser did not open, open:\n");
  console.log(`  ${session.url}\n`);
  console.log("  Waiting for the browser…");

  try {
    const credentials = await session.result;
    console.log(`\n  Signed in. Credentials: ${defaultCredentialsPath()}\n`);

    const result = await fetchMe(config, credentials.accessToken);
    if (result.ok) {
      const { me } = result;
      console.log(`  ${me.user.id} · ${me.boards} board${me.boards === 1 ? "" : "s"}\n`);
      return 0;
    }

    if (result.kind === "unreachable") {
      console.log(`  Saved, but could not reach the API at ${config.apiUrl}. Is it running?\n`);
      return 0;
    }

    if (result.kind === "plan_required") {
      // The login is good and stays saved, so the next start reports the plan
      // straight away instead of sending the person to the browser again.
      console.log(`  ${result.message}\n`);
      return 1;
    }

    console.log(`  Saved, but ${rejectedMessage(config, result.status)}\n`);
    // The token is on disk, but this API will not accept it: the caller must
    // not open a board that cannot work. A fresh login with matching config is
    // the only fix.
    return 1;
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n`);
    return 1;
  } finally {
    await session.close();
  }
}

export async function whoamiCommand(argv: string[]): Promise<number> {
  const stored = loadCredentials();
  if (!stored) {
    console.error("\n  Not signed in. Run `zelio login`.\n");
    return 1;
  }

  let config: CloudConfig;
  try {
    config = resolveConfig(
      overrides(argv, {
        issuer: stored.issuer,
        clientId: stored.clientId,
        resource: stored.resource,
        // Where the login happened, not wherever the shell points today.
        apiUrl: stored.apiUrl,
      }),
    );
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n`);
    return 1;
  }

  try {
    const credentials = await accessTokenFor(config, stored);
    const result = await fetchMe(config, credentials.accessToken);

    if (!result.ok) {
      if (result.kind === "unreachable") {
        console.error(`\n  Could not reach the API at ${config.apiUrl}.\n`);
      } else if (result.kind === "plan_required") {
        console.error(`\n  ${result.message}\n`);
      } else {
        console.error(`\n  ${rejectedMessage(config, result.status)}\n`);
      }
      return 1;
    }

    const { me } = result;
    console.log(`\n  ${me.user.id} · ${me.boards} board${me.boards === 1 ? "" : "s"}\n`);
    return 0;
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n`);
    return 1;
  }
}

export function logoutCommand(): number {
  const removed = clearCredentials();
  console.log(removed ? "\n  Signed out. Credentials deleted.\n" : "\n  Not signed in.\n");
  return 0;
}
