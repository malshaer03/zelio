import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { loadOrCreateTunnelSecret, readBoardState } from "./board.js";
import { accessTokenFor } from "./command.js";
import { DEFAULT_API_URL, resolveConfig, type CloudConfig } from "./config.js";
import { defaultCredentialsPath, loadCredentials } from "./credentials.js";
import type { PushNudge } from "./push-nudge.js";
import { createTunnelClient, dialWebSocket, type TunnelClient } from "./tunnel.js";

/**
 * The Mac side of the phone tunnel.
 *
 * It dials out, so the machine never opens an inbound port. Every request that
 * arrives on the socket is executed in-process against the live Hono app; the
 * phone and the relay never see the local shell token. Reconnects use the same
 * credentials the local board already has, and the per-board secret in the
 * hello frame is the only thing the DO needs to recognise this Mac.
 */

export interface BoardRelayOptions {
  /** The board's `.zelio` directory; `board.json` and `tunnel-secret` live here. */
  zelioDir: string;
  /** The local Hono server's port. */
  port: number;
  /** The Mac's build hash, sent in hello for the version-skew banner. */
  build: string;
  /** The current board revision, sent in hello and on every tick. */
  rev?: () => number;
  /** The live local app. The tunnel calls `fetch` in-process. */
  app: { fetch(request: Request): Response | Promise<Response> };
  apiUrl?: string;
  credentialsFile?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  log?: Pick<Console, "log" | "warn">;
  heartbeatMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

export interface BoardRelay {
  start(): void;
  stop(): void;
  /**
   * Tries to connect now instead of at the next scheduled retry. Called after a
   * sign-in from the board, so Pair phone does not wait out the login backoff.
   */
  retry(): void;
  /**
   * Registers a fresh one-time code with the DO and returns the link the QR
   * encodes. Null means the tunnel is not connected; a code nobody can reach is
   * worse than an honest "not yet".
   */
  pair(): { url: string; expiresAt: string } | null;
  /** A content-free board tick. The DO relays it to every phone socket. */
  notifyChange(rev: number): void;
  /** A "a card moved" hint for background push: title, from-state and to-state. */
  nudge(move: PushNudge): void;
  plannerQuestion(conversationId: string): Promise<void>;
}

const NO_BOARD_RETRY_MS = 2_000;
const NO_LOGIN_RETRY_MS = 30_000;
const PREPARE_RETRY_MS = 30_000;
const PAIR_TTL_MS = 10 * 60 * 1_000;

export function createBoardRelay(options: BoardRelayOptions): BoardRelay {
  const env = options.env ?? process.env;
  const log = options.log ?? console;
  const fetchImpl = options.fetchImpl ?? fetch;
  const credentialsFile = options.credentialsFile ?? defaultCredentialsPath(env);
  // Read per attempt: the board starts signed out, and a later sign-in writes
  // the API it chose into the credentials file.
  const currentApiUrl = () =>
    (
      options.apiUrl ??
      env.ZELIO_API_URL ??
      loadCredentials(credentialsFile)?.apiUrl ??
      DEFAULT_API_URL
    ).replace(/\/+$/, "");
  const boardFile = join(options.zelioDir, "board.json");
  const secret = loadOrCreateTunnelSecret(options.zelioDir);

  let client: TunnelClient | null = null;
  let boardId: string | null = null;
  let config: CloudConfig | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let preparing = false;
  let stopped = false;

  const schedule = (delay: number) => {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void prepare();
    }, delay);
    retryTimer.unref?.();
  };

  async function prepare(): Promise<void> {
    if (stopped || preparing || client) return;
    preparing = true;
    try {
      const board = readBoardState(boardFile);
      if (!board) {
        // The presence loop may still be registering the board.
        schedule(NO_BOARD_RETRY_MS);
        return;
      }

      const stored = loadCredentials(credentialsFile);
      if (!stored) {
        schedule(NO_LOGIN_RETRY_MS);
        return;
      }

      const resolved = resolveConfig(
        {
          issuer: stored.issuer,
          clientId: stored.clientId,
          resource: stored.resource,
          apiUrl: currentApiUrl(),
        },
        env,
      );
      const url = `${resolved.apiUrl.replace(/^http/, "ws")}/v1/boards/${board.boardId}/socket`;

      boardId = board.boardId;
      config = resolved;
      client = createTunnelClient({
        boardId: board.boardId,
        build: options.build,
        secret,
        rev: options.rev,
        port: options.port,
        app: options.app,
        url,
        heartbeatMs: options.heartbeatMs,
        reconnectBaseMs: options.reconnectBaseMs,
        reconnectMaxMs: options.reconnectMaxMs,
        log,
        dial: async () => {
          // The access token is refreshed on every reconnect, not once at
          // startup: a laptop that slept for an hour still dials back in.
          const current = loadCredentials(credentialsFile) ?? stored;
          const credentials = await accessTokenFor(resolved, current, fetchImpl, credentialsFile);
          return dialWebSocket(url, { authorization: `Bearer ${credentials.accessToken}` });
        },
      });
      client.start();
    } catch (error) {
      log.warn(
        `  Phone tunnel: ${
          error instanceof Error ? error.message.slice(0, 200) : "the connection failed"
        }. Retrying in the background.`,
      );
      schedule(PREPARE_RETRY_MS);
    } finally {
      preparing = false;
    }
  }

  return {
    start() {
      if (!stopped && (client || retryTimer || preparing)) return;
      stopped = false;
      void prepare();
    },

    retry() {
      if (stopped || client || preparing) return;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      void prepare();
    },

    stop() {
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      client?.stop();
      client = null;
    },

    notifyChange(rev) {
      client?.notifyChange(rev);
    },

    nudge(move) {
      client?.nudge(move);
    },
    async plannerQuestion(conversationId) {
      if (!client) throw new Error("Phone alert unavailable: cloud relay is disconnected");
      await client.plannerQuestion(conversationId);
    },

    pair() {
      if (!client?.connected() || !boardId || !config) return null;

      const code = randomBytes(32).toString("base64url");
      const expiresAt = Date.now() + PAIR_TTL_MS;
      if (!client.announcePair(code, expiresAt)) return null;

      // The code is in the fragment: it never reaches a request line or a proxy
      // log. The device token that replaces it is HttpOnly and never in the URL.
      const url = `${config.apiUrl}/#/pair?board=${boardId}&code=${encodeURIComponent(code)}`;
      return { url, expiresAt: new Date(expiresAt).toISOString() };
    },
  };
}
