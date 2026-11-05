import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import qrcode from "qrcode-terminal";

/**
 * Pairing is a one-time code shown by the running board, not a long-lived
 * bearer. The local server registers the code with the Durable Object over its
 * outbound tunnel; the phone exchanges it for an HttpOnly cookie. This command
 * only asks the local server for a fresh code and prints the QR.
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
  /** The local board port. Defaults to 7400. */
  port?: number;
  /** The repo root; `.zelio/token` is read from here. */
  root?: string;
  /** Injected by tests so no local file is read. */
  token?: string;
  fetchImpl?: typeof fetch;
}

export interface PairOptions {
  fetchImpl?: typeof fetch;
  /** Injected by tests so no QR is printed. */
  qr?: (url: string) => void;
  log?: Pick<Console, "log" | "error">;
  env?: NodeJS.ProcessEnv;
}

function flagValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function isLoopback(url: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * One request to the local board. The board must be running: it owns the
 * tunnel that can reach the DO, and it is the only thing that can mint a code.
 */
export async function fetchPairLink(options: PairLinkOptions = {}): Promise<PairLink> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const root = resolve(options.root ?? process.cwd());
  const port = options.port ?? 7400;

  let token = options.token?.trim() ?? "";
  if (!token) {
    try {
      token = readFileSync(join(root, ".zelio", "token"), "utf8").trim();
    } catch {
      throw new PairError(
        409,
        "No local board token found. Start zelio in this repo, then run pair again.",
      );
    }
  }
  if (!token) {
    throw new PairError(409, "The local board token is empty. Restart zelio.");
  }

  let response: Response;
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}/api/cloud/pair`, {
      method: "POST",
      headers: { "x-zelio-token": token, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new PairError(
      502,
      `Could not reach the local board on 127.0.0.1:${port}. Keep zelio running in this repo.`,
    );
  }

  if (response.status === 409) {
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new PairError(
      409,
      typeof body.error === "string"
        ? body.error
        : "The phone tunnel is not connected yet. Keep zelio running and signed in.",
    );
  }
  if (response.status === 401) {
    throw new PairError(401, "The local board rejected its own token. Restart zelio.");
  }
  if (!response.ok) {
    throw new PairError(502, `The local board answered ${response.status}.`);
  }

  const body = (await response.json().catch(() => null)) as {
    url?: unknown;
    expiresAt?: unknown;
  } | null;
  if (typeof body?.url !== "string" || body.url.length === 0) {
    throw new PairError(502, "The local board returned no pairing link.");
  }
  return {
    url: body.url,
    expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : "",
  };
}

export async function pairCommand(argv: string[], options: PairOptions = {}): Promise<number> {
  const log = options.log ?? console;
  const rootFlag = flagValue(argv, "--root");
  const root = rootFlag ? resolve(rootFlag) : process.cwd();
  const portFlag = flagValue(argv, "--port");
  const port = portFlag && Number.isFinite(Number(portFlag)) ? Number(portFlag) : 7400;

  try {
    const link = await fetchPairLink({
      root,
      port,
      fetchImpl: options.fetchImpl,
    });

    log.log("\n  Scan this with your phone:\n");
    log.log(`  ${link.url}\n`);

    if (options.qr) {
      options.qr(link.url);
    } else {
      qrcode.generate(link.url, { small: true }, (code) => log.log(code));
    }

    log.log("\n  The code is one-time and lasts 10 minutes. Pair again for another phone.\n");
    if (isLoopback(link.url)) {
      log.log(
        "  Note: this URL only works on this Mac. Set ZELIO_API_URL to a deployed API URL for a real phone.\n",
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
