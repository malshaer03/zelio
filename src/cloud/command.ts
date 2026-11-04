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
  user: { id: string };
  boards: number;
}

/**
 * A missing answer and a rejected answer are different problems with different
 * fixes: "is the API running" versus "this token belongs to another API".
 */
type MeResult =
  | { ok: true; me: Me }
  | { ok: false; kind: "unreachable" }
  | { ok: false; kind: "rejected"; status: number };

export async function fetchMe(
  config: CloudConfig,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MeResult> {
  try {
    const response = await fetchImpl(`${config.apiUrl}/v1/me`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return { ok: false, kind: "rejected", status: response.status };
    return { ok: true, me: (await response.json()) as Me };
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
