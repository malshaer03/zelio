import { join, resolve } from "node:path";
import qrcode from "qrcode-terminal";

import { readBoardState } from "./board.js";
import { accessTokenFor } from "./command.js";
import { resolveConfig, type CloudConfig } from "./config.js";
import {
  defaultCredentialsPath,
  loadCredentials,
  saveCredentials,
  type Credentials,
} from "./credentials.js";
import { refreshCredentials } from "./token.js";

/**
 * The pair command and the board's phone button turn the registered board into
 * a scannable link.
 *
 * The link points at the Worker's phone page and carries a signed bearer in
 * the URL fragment. Fragments are never sent in an HTTP request line or a
 * proxy log; the page moves it into localStorage and sends it as an
 * Authorization header. Rotating the Worker's MOBILE_TOKEN_SECRET revokes
 * every phone, which is the POC's chosen tradeoff.
 */

export type PairStatus = 400 | 401 | 404 | 409 | 502 | 503;

export class PairError extends Error {
  readonly status: PairStatus;

  constructor(status: PairStatus, message: string) {
    super(message);
    this.name = "PairError";
    this.status = status;
  }
}

export interface PairLink {
  url: string;
  expiresAt: string;
}

export interface PairLinkOptions {
  boardId: string;
  fetchImpl?: typeof fetch;
  credentialsFile?: string;
  env?: NodeJS.ProcessEnv;
  apiUrl?: string;
}

export interface PairOptions {
  fetchImpl?: typeof fetch;
  /** Injected by tests so no QR is printed. */
  qr?: (url: string) => void;
  log?: Pick<Console, "log" | "error">;
  credentialsFile?: string;
  env?: NodeJS.ProcessEnv;
}

function flagValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function configFor(credentials: Credentials, env: NodeJS.ProcessEnv, apiUrl?: string): CloudConfig {
  const fromEnv = env.ZELIO_API_URL?.trim();
  return resolveConfig(
    {
      issuer: credentials.issuer,
      clientId: credentials.clientId,
      resource: credentials.resource,
      // Flag, then environment, then the API the login was actually made
      // against. The last one is what makes `zelio pair` work without exports.
      apiUrl: apiUrl ?? (fromEnv || credentials.apiUrl),
    },
    env,
  );
}

async function mintToken(
  config: CloudConfig,
  boardId: string,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<Response> {
  try {
    return await fetchImpl(`${config.apiUrl}/v1/boards/${boardId}/mobile-token`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (cause) {
    throw new PairError(502, `Could not reach ${config.apiUrl}: ${(cause as Error).message}`);
  }
}

const isLoopback = (url: string) => {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
};

/**
 * The one place a phone link is minted. The CLI prints it as a QR; the local
 * board's dialog renders it as a PNG data URL. Neither writes anything.
 */
export async function createPairLink(options: PairLinkOptions): Promise<PairLink> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const credentialsFile = options.credentialsFile ?? defaultCredentialsPath(env);

  const stored = loadCredentials(credentialsFile);
  if (!stored) {
    throw new PairError(401, "Not signed in. Run the login command first.");
  }

  let config: CloudConfig;
  try {
    config = configFor(stored, env, options.apiUrl);
  } catch (error) {
    throw new PairError(502, (error as Error).message);
  }

  try {
    let credentials = await accessTokenFor(config, stored, fetchImpl, credentialsFile);
    let response = await mintToken(config, options.boardId, credentials.accessToken, fetchImpl);

    if (response.status === 401) {
      credentials = await refreshCredentials(config, credentials, fetchImpl);
      saveCredentials(credentials, credentialsFile);
      response = await mintToken(config, options.boardId, credentials.accessToken, fetchImpl);
    }

    if (response.status === 404) {
      throw new PairError(
        404,
        "The cloud no longer knows this board. Restart the local board in this repo so it registers again.",
      );
    }

    if (response.status === 503) {
      throw new PairError(
        503,
        "The API has mobile turned off. Set MOBILE_TOKEN_SECRET on the Worker.",
      );
    }

    if (response.status === 401) {
      throw new PairError(
        502,
        `The API at ${config.apiUrl} rejected this session (401). It was issued by ` +
          `${new URL(config.issuer).host} for ${config.resource}; log in again against ` +
          "the API you are pointing at.",
      );
    }

    if (!response.ok) {
      throw new PairError(502, `The API answered ${response.status}.`);
    }

    const body = (await response.json()) as { token?: unknown; expiresAt?: unknown };
    if (typeof body.token !== "string" || body.token.length === 0) {
      throw new PairError(502, "The API returned no mobile token.");
    }

    return {
      url: `${config.apiUrl}/b/${options.boardId}#${encodeURIComponent(body.token)}`,
      expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : "",
    };
  } catch (error) {
    if (error instanceof PairError) throw error;
    throw new PairError(
      401,
      error instanceof Error ? error.message : "Could not create a pairing link.",
    );
  }
}

export async function pairCommand(argv: string[], options: PairOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const log = options.log ?? console;

  const rootFlag = flagValue(argv, "--root");
  const root = rootFlag ? resolve(rootFlag) : process.cwd();
  const board = readBoardState(join(root, ".zelio", "board.json"));

  if (!board) {
    log.error(
      "\n  This repo has no board id yet. Start the local board here once so it can register, then run pair again.\n",
    );
    return 1;
  }

  try {
    const link = await createPairLink({
      boardId: board.boardId,
      fetchImpl: options.fetchImpl,
      credentialsFile: options.credentialsFile,
      env,
      apiUrl: flagValue(argv, "--api-url"),
    });

    log.log("\n  Scan this with your phone:\n");
    log.log(`  ${link.url}\n`);

    if (options.qr) {
      options.qr(link.url);
    } else {
      qrcode.generate(link.url, { small: true }, (code) => log.log(code));
    }

    log.log("\n  The link lasts 30 days. Rotating MOBILE_TOKEN_SECRET revokes every phone.\n");
    if (isLoopback(link.url)) {
      log.log(
        "  Note: this URL only works on this Mac. Set ZELIO_API_URL to a LAN or deployed API URL for a real phone.\n",
      );
    }

    return 0;
  } catch (error) {
    log.error(
      `\n  ${error instanceof Error ? error.message : "Could not create a pairing link."}\n`,
    );
    return 1;
  }
}
