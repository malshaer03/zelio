import { join } from "node:path";
import WebSocket from "ws";

import { readBoardState } from "./board.js";
import { accessTokenFor } from "./command.js";
import { DEFAULT_API_URL, resolveConfig, type CloudConfig } from "./config.js";
import { defaultCredentialsPath, loadCredentials } from "./credentials.js";

/**
 * The Mac side of the relay.
 *
 * It dials out, so the machine never opens an inbound port. Every request that
 * arrives on the socket is checked against a two-path whitelist and executed
 * against the loopback board with the local server token. The phone and the
 * relay never see that token.
 */

export interface BoardRelayOptions {
  /** The board's `.zelio` directory; `board.json` supplies the board id. */
  zelioDir: string;
  /** The local Hono server's port. */
  port: number;
  /** The local server token, attached to every forwarded request. */
  token: string;
  apiUrl?: string;
  credentialsFile?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  log?: Pick<Console, "log" | "warn">;
}

export interface BoardRelay {
  start(): void;
  stop(): void;
}

const MAX_RESPONSE_CHARS = 512 * 1024;
const LOCAL_TIMEOUT_MS = 8_000;
const MAX_RETRY_MS = 30_000;
const NO_BOARD_RETRY_MS = 2_000;
const NO_LOGIN_RETRY_MS = 30_000;

const ALLOWED_PATHS = [/^\/api\/mobile\/board$/, /^\/api\/mobile\/tickets\/[A-Za-z0-9_-]{1,80}$/];

function isAllowed(path: string): boolean {
  return ALLOWED_PATHS.some((pattern) => pattern.test(path));
}

interface RelayFrame {
  t?: unknown;
  id?: unknown;
  path?: unknown;
}

export function createBoardRelay(options: BoardRelayOptions): BoardRelay {
  const env = options.env ?? process.env;
  const log = options.log ?? console;
  const fetchImpl = options.fetchImpl ?? fetch;
  const credentialsFile = options.credentialsFile ?? defaultCredentialsPath(env);
  // Same rule as the presence loop: the login's API URL is the fallback, not
  // an environment variable the person has to remember.
  const apiUrl = (
    options.apiUrl ??
    env.ZELIO_API_URL ??
    loadCredentials(credentialsFile)?.apiUrl ??
    DEFAULT_API_URL
  ).replace(/\/+$/, "");
  const boardFile = join(options.zelioDir, "board.json");

  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let connecting = false;
  let retryMs = 1_000;
  let status: "unknown" | "connected" | "warned" = "unknown";

  const schedule = (delay: number) => {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delay);
    retryTimer.unref();
  };

  const noteConnected = () => {
    if (status === "connected") return;
    const recovered = status === "warned";
    status = "connected";
    retryMs = 1_000;
    log.log(recovered ? "  Phone relay is back." : "  Phone relay connected.");
  };

  const noteProblem = (message: string) => {
    if (status === "warned") return;
    status = "warned";
    log.warn(`  Phone relay: ${message}. Retrying in the background.`);
  };

  const send = (frame: unknown) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  };

  async function forward(id: string, path: string): Promise<void> {
    if (!isAllowed(path)) {
      send({
        t: "res",
        id,
        status: 404,
        body: JSON.stringify({ error: "not found", code: "not_found" }),
      });
      return;
    }

    try {
      const response = await fetchImpl(`http://127.0.0.1:${options.port}${path}`, {
        headers: { "x-zelio-token": options.token, accept: "application/json" },
        signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS),
      });
      const body = await response.text();

      if (body.length > MAX_RESPONSE_CHARS) {
        send({
          t: "res",
          id,
          status: 502,
          body: JSON.stringify({
            error: "the board answer is too large",
            code: "response_too_large",
          }),
        });
        return;
      }

      send({ t: "res", id, status: response.status, body });
    } catch (error) {
      send({
        t: "res",
        id,
        status: 502,
        body: JSON.stringify({
          error: error instanceof Error ? error.message : "the local board did not answer",
          code: "local_failed",
        }),
      });
    }
  }

  async function connect(): Promise<void> {
    if (stopped || connecting || socket) return;
    connecting = true;

    try {
      const board = readBoardState(boardFile);
      if (!board) {
        // The presence module may still be registering the board; wait quietly.
        schedule(NO_BOARD_RETRY_MS);
        return;
      }

      const stored = loadCredentials(credentialsFile);
      if (!stored) {
        schedule(NO_LOGIN_RETRY_MS);
        return;
      }

      let config: CloudConfig;
      try {
        config = resolveConfig(
          {
            issuer: stored.issuer,
            clientId: stored.clientId,
            resource: stored.resource,
            apiUrl,
          },
          env,
        );
      } catch {
        schedule(NO_LOGIN_RETRY_MS);
        return;
      }

      const credentials = await accessTokenFor(config, stored, fetchImpl, credentialsFile);
      const url = `${config.apiUrl.replace(/^http/, "ws")}/v1/boards/${board.boardId}/socket`;

      const next = new WebSocket(url, {
        headers: { authorization: `Bearer ${credentials.accessToken}` },
      });
      socket = next;

      next.on("open", () => noteConnected());

      next.on("message", (data) => {
        const text = Array.isArray(data) ? Buffer.concat(data).toString() : data.toString();
        let frame: RelayFrame;
        try {
          frame = JSON.parse(text) as RelayFrame;
        } catch {
          return;
        }
        if (frame.t !== "req" || typeof frame.id !== "string" || typeof frame.path !== "string") {
          return;
        }
        void forward(frame.id, frame.path);
      });

      next.on("error", (error) => {
        noteProblem(error.message.slice(0, 200));
      });

      // A rejected upgrade does not always surface as a close, so terminate
      // explicitly to guarantee the reconnect path runs.
      next.on("unexpected-response", (_request, response) => {
        noteProblem(`the relay answered ${response.statusCode ?? "no status"}`);
        next.terminate();
      });

      next.on("close", () => {
        if (socket === next) socket = null;
        if (stopped) return;
        schedule(retryMs);
        retryMs = Math.min(MAX_RETRY_MS, retryMs * 2);
      });
    } catch (error) {
      noteProblem(error instanceof Error ? error.message.slice(0, 200) : "the connection failed");
      schedule(retryMs);
      retryMs = Math.min(MAX_RETRY_MS, retryMs * 2);
    } finally {
      connecting = false;
    }
  }

  return {
    start() {
      if (!stopped && (socket || retryTimer || connecting)) return;
      stopped = false;
      void connect();
    },

    stop() {
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      const current = socket;
      socket = null;
      if (current) {
        try {
          current.close(1000, "the local board is shutting down");
        } catch {
          // Already closed.
        }
      }
    },
  };
}
