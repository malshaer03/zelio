import type { CloudConfig, ConfigOverrides } from "./config.js";
import { resolveConfig } from "./config.js";
import {
  clearCredentials,
  defaultCredentialsPath,
  isExpiring,
  loadCredentials,
  saveCredentials,
  type Credentials,
} from "./credentials.js";
import { startLogin } from "./login.js";
import { refreshCredentials } from "./token.js";

export interface CommandDeps {
  openBrowser?: (url: string) => void;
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

async function fetchMe(
  config: CloudConfig,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Me | null> {
  try {
    const response = await fetchImpl(`${config.apiUrl}/v1/me`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return null;
    return (await response.json()) as Me;
  } catch {
    return null;
  }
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
    config = resolveConfig(overrides(argv));
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n`);
    return 1;
  }

  console.log(`\n  Signing in to ${new URL(config.issuer).host}\n`);

  let session;
  try {
    session = await startLogin(config, { openBrowser: noOpen ? undefined : deps.openBrowser });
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

    const me = await fetchMe(config, credentials.accessToken);
    if (me) {
      console.log(`  ${me.user.id} · ${me.boards} board${me.boards === 1 ? "" : "s"}\n`);
    } else {
      console.log(`  Saved, but ${config.apiUrl} did not answer. Is the API running?\n`);
    }

    return 0;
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
      }),
    );
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n`);
    return 1;
  }

  try {
    const credentials = await accessTokenFor(config, stored);
    const me = await fetchMe(config, credentials.accessToken);

    if (!me) {
      console.error(`\n  Could not reach the API at ${config.apiUrl}.\n`);
      return 1;
    }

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
