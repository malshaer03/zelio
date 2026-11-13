import WebSocket from "ws";

import { PLAN_TURN_CLIENT_WAIT_MS } from "../limits.js";
import { markTunnelRequest, tunnelAllows, tunnelPathname } from "../server/principal.js";
import type { PushNudge } from "./push-nudge.js";

/**
 * The Mac side of the tunnel.
 *
 * It dials out, so the machine never opens an inbound port. A frame from the
 * Durable Object becomes an in-process Request against the live Hono app; the
 * board's own handlers decide the answer. No loopback HTTP hop, no shell token
 * on the wire, and no ticket content leaves the machine except as the answer
 * to a request the phone actually made.
 *
 * The frame envelope carries `enc: null` today. That is the seam for end-to-end
 * encryption later: every frame already has a place for an encrypted body.
 */

export const TUNNEL_PROTOCOL = 1;
export const TUNNEL_HEARTBEAT_MS = 20_000;
export const TUNNEL_CHUNK_CHARS = 64 * 1024;
export const TUNNEL_MAX_BODY_CHARS = 4 * 1024 * 1024;
export const TUNNEL_DEFAULT_TIMEOUT_MS = 15_000;
export const TUNNEL_SNAPSHOT_TIMEOUT_MS = 40_000;
export const TUNNEL_TICKET_TIMEOUT_MS = 30_000;
export const TUNNEL_PLAN_TIMEOUT_MS = PLAN_TURN_CLIENT_WAIT_MS;

/** The only request headers a phone may influence. Everything else is dropped. */
const REQUEST_HEADERS = new Set(["content-type", "accept", "if-none-match", "idempotency-key"]);
/** The only response headers the phone needs. A Mac cannot set cookies through the tunnel. */
const RESPONSE_HEADERS = ["content-type", "etag", "cache-control"] as const;

export interface TunnelSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onOpen(listener: () => void): void;
  onMessage(listener: (data: string) => void): void;
  onClose(listener: () => void): void;
  onError(listener: (error: Error) => void): void;
}

export interface TunnelApp {
  fetch(request: Request): Response | Promise<Response>;
}

export interface TunnelClientOptions {
  /** The board this socket belongs to. Sent in hello and used to mark Requests. */
  boardId: string;
  /** The build hash the phone compares with /api/version. */
  build: string;
  /** Per-board secret. The DO hashes and checks it; it is never logged. */
  secret: string;
  /** The current board revision, sent in hello so a new DO has it immediately. */
  rev?: () => number;
  /** Local server port, so the in-process Request has the real loopback URL. */
  port: number;
  app: TunnelApp;
  /** Dials one socket. Injected by tests; production uses `dialWebSocket`. */
  dial?: (url: string, headers: Record<string, string>) => TunnelSocket | Promise<TunnelSocket>;
  url: string;
  /** Extra transport headers (today: the owner's bearer). Never includes x-zelio-*. */
  headers?: Record<string, string>;
  heartbeatMs?: number;
  plannerQuestionTimeoutMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  random?: () => number;
  log?: Pick<Console, "log" | "warn">;
  now?: () => number;
}

export interface TunnelClient {
  start(): void;
  stop(): void;
  /** A content-free board tick. The DO relays it; the phone refetches. */
  notifyChange(rev: number): void;
  /**
   * "A card moved" for background push: the ticket's title plus the state it
   * left and the state it entered. The title is already clipped to one line.
   * Lost while offline; never queued.
   */
  nudge(move: PushNudge): void;
  /** Resolves only after the cloud confirms push-service acceptance. */
  plannerQuestion(conversationId: string): Promise<void>;
  /** Registers a one-time pairing code with the DO. False means not connected. */
  announcePair(code: string, expiresAt: number): boolean;
  connected(): boolean;
}

interface RequestFrame {
  t: "req";
  id: string;
  method: string;
  path: string;
  headers?: unknown;
  body?: unknown;
  bodyEncoding?: unknown;
}

function headerRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    const key = name.toLowerCase();
    if (!REQUEST_HEADERS.has(key)) continue;
    if (typeof raw !== "string") continue;
    out[key] = raw;
  }
  return out;
}

function timeoutFor(pathname: string): number {
  if (
    pathname === "/api/snapshot" ||
    pathname === "/api/tickets" ||
    pathname === "/api/runs/latest"
  ) {
    return TUNNEL_SNAPSHOT_TIMEOUT_MS;
  }
  if (/^\/api\/tickets\/[A-Za-z0-9_-]{1,80}$/.test(pathname)) return TUNNEL_TICKET_TIMEOUT_MS;
  if (pathname.startsWith("/api/orchestrator")) return TUNNEL_PLAN_TIMEOUT_MS;
  return TUNNEL_DEFAULT_TIMEOUT_MS;
}

/** A small, non-JSON-specific answer. Never echoes the local error text. */
function errorBody(error: string, code: string): string {
  return JSON.stringify({ error, code });
}

export function dialWebSocket(
  url: string,
  headers: Record<string, string>,
  WebSocketImpl: typeof WebSocket = WebSocket,
): TunnelSocket {
  const socket = new WebSocketImpl(url, { headers });
  return {
    send(data) {
      if (socket.readyState === WebSocketImpl.OPEN) socket.send(data);
    },
    close(code, reason) {
      socket.close(code, reason);
    },
    onOpen(listener) {
      socket.on("open", listener);
    },
    onMessage(listener) {
      socket.on("message", (data) => {
        const text = Array.isArray(data)
          ? Buffer.concat(data).toString()
          : Buffer.isBuffer(data)
            ? data.toString()
            : String(data);
        listener(text);
      });
    },
    onClose(listener) {
      socket.on("close", listener);
    },
    onError(listener) {
      socket.on("error", (error) => listener(error instanceof Error ? error : new Error("socket")));
    },
  };
}

export function createTunnelClient(options: TunnelClientOptions): TunnelClient {
  const log = options.log ?? console;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const heartbeatMs = options.heartbeatMs ?? TUNNEL_HEARTBEAT_MS;
  const baseMs = options.reconnectBaseMs ?? 1_000;
  const maxMs = options.reconnectMaxMs ?? 30_000;
  const dial = options.dial ?? ((url, headers) => dialWebSocket(url, headers));

  let socket: TunnelSocket | null = null;
  let open = false;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let beatTimer: ReturnType<typeof setInterval> | null = null;
  let attempt = 0;
  let warned = false;
  let nudgeSequence = 0;
  const pendingNudges = new Map<string, { finish: (error?: string) => void }>();
  const failNudges = () => {
    for (const pending of pendingNudges.values())
      pending.finish("Phone alert unavailable: cloud relay disconnected");
  };

  const send = (frame: unknown) => {
    if (!open || !socket) return;
    socket.send(JSON.stringify(frame));
  };

  const clearBeat = () => {
    if (beatTimer) clearInterval(beatTimer);
    beatTimer = null;
  };

  const schedule = () => {
    if (stopped || retryTimer) return;
    const ceiling = Math.min(maxMs, baseMs * 2 ** attempt);
    // Full jitter: two Macs cannot march back in lockstep after a cloud blip.
    const delay = Math.max(50, Math.round(ceiling * (0.5 + random() / 2)));
    attempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delay);
    retryTimer.unref?.();
  };

  const noteProblem = (message: string) => {
    if (warned) return;
    warned = true;
    log.warn(`  Phone tunnel: ${message}. Retrying in the background.`);
  };

  const noteConnected = () => {
    const recovered = warned;
    warned = false;
    attempt = 0;
    log.log(recovered ? "  Phone tunnel is back." : "  Phone tunnel connected.");
  };

  async function answer(frame: RequestFrame): Promise<void> {
    const pathname = tunnelPathname(frame.path);
    if (!pathname || !tunnelAllows(frame.method, frame.path)) {
      send({
        t: "res",
        id: frame.id,
        seq: 0,
        last: true,
        status: 403,
        headers: { "content-type": "application/json" },
        body: errorBody("not available over the tunnel", "forbidden"),
        enc: null,
      });
      return;
    }

    const headers = headerRecord(frame.headers);
    const method = frame.method.toUpperCase();
    const encoded =
      method === "GET" || method === "HEAD" || frame.body === undefined || frame.body === null
        ? undefined
        : typeof frame.body === "string"
          ? frame.body
          : undefined;
    // A screenshot or recording arrives base64-encoded because the frame is
    // JSON. The Request body itself is the original bytes.
    const body =
      encoded !== undefined && frame.bodyEncoding === "base64"
        ? Uint8Array.from(Buffer.from(encoded, "base64"))
        : encoded;

    let request: Request;
    try {
      request = new Request(`http://127.0.0.1:${options.port}${frame.path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
      });
      // The marker is the tunnel's credential. No header can create it.
      markTunnelRequest(request, { kind: "tunnel", boardId: options.boardId });
    } catch {
      send({
        t: "res",
        id: frame.id,
        seq: 0,
        last: true,
        status: 400,
        headers: { "content-type": "application/json" },
        body: errorBody("that request could not be built", "invalid_request"),
        enc: null,
      });
      return;
    }

    let response: Response;
    const timeout = timeoutFor(pathname);
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      response = await Promise.race([
        Promise.resolve(options.app.fetch(request)),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), timeout);
          timer.unref?.();
        }),
      ]);
    } catch {
      send({
        t: "res",
        id: frame.id,
        seq: 0,
        last: true,
        status: 504,
        headers: { "content-type": "application/json" },
        body: errorBody("the board did not answer in time", "timeout"),
        enc: null,
      });
      return;
    } finally {
      if (timer) clearTimeout(timer);
    }

    let bodyText = "";
    if (response.status !== 204 && response.status !== 304) {
      try {
        bodyText = await response.text();
      } catch {
        bodyText = "";
      }
    }

    if (bodyText.length > TUNNEL_MAX_BODY_CHARS) {
      send({
        t: "res",
        id: frame.id,
        seq: 0,
        last: true,
        status: 502,
        headers: { "content-type": "application/json" },
        body: errorBody("the board answer is too large for the tunnel", "response_too_large"),
        enc: null,
      });
      return;
    }

    const outHeaders: Record<string, string> = {};
    for (const name of RESPONSE_HEADERS) {
      const value = response.headers.get(name);
      if (value) outHeaders[name] = value;
    }
    if (!outHeaders["content-type"]) outHeaders["content-type"] = "application/json";

    // Small answers are one frame. Large ones are split at 256 KiB or less;
    // 64K characters is at most 256 KiB even when every character is 4 bytes.
    if (bodyText.length <= TUNNEL_CHUNK_CHARS) {
      send({
        t: "res",
        id: frame.id,
        seq: 0,
        last: true,
        status: response.status,
        headers: outHeaders,
        body: bodyText,
        enc: null,
      });
      return;
    }

    let seq = 0;
    for (let offset = 0; offset < bodyText.length; offset += TUNNEL_CHUNK_CHARS) {
      const chunk = bodyText.slice(offset, offset + TUNNEL_CHUNK_CHARS);
      const last = offset + TUNNEL_CHUNK_CHARS >= bodyText.length;
      send({
        t: "res",
        id: frame.id,
        seq,
        last,
        status: response.status,
        headers: outHeaders,
        body: chunk,
        enc: null,
      });
      seq += 1;
    }
  }

  function onFrame(text: string): void {
    let frame: {
      t?: unknown;
      id?: unknown;
      method?: unknown;
      path?: unknown;
      accepted?: unknown;
      failed?: unknown;
      error?: unknown;
    };
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (frame.t === "nudge-result" && typeof frame.id === "string") {
      const pending = pendingNudges.get(frame.id);
      if (!pending) return;
      const accepted = frame.accepted;
      const failed = frame.failed;
      if (
        typeof accepted !== "number" ||
        !Number.isSafeInteger(accepted) ||
        accepted < 0 ||
        typeof failed !== "number" ||
        !Number.isSafeInteger(failed) ||
        failed < 0
      ) {
        pending.finish("Phone alert unavailable: invalid cloud delivery result");
      } else if (accepted === 0 || failed > 0 || frame.error) {
        pending.finish(
          "Phone alert unavailable: no enabled phone accepted the alert, or push delivery failed",
        );
      } else pending.finish();
      return;
    }
    if (
      frame.t !== "req" ||
      typeof frame.id !== "string" ||
      typeof frame.method !== "string" ||
      typeof frame.path !== "string"
    ) {
      return;
    }
    void answer({
      t: "req",
      id: frame.id,
      method: frame.method,
      path: frame.path,
      headers: (frame as { headers?: unknown }).headers,
      body: (frame as { body?: unknown }).body,
      bodyEncoding: (frame as { bodyEncoding?: unknown }).bodyEncoding,
    });
  }

  async function connect(): Promise<void> {
    if (stopped || socket) return;
    let next: TunnelSocket;
    try {
      const dialled = dial(options.url, options.headers ?? {});
      // A synchronous dial (the tests, and the in-process wrapper) finishes
      // attaching listeners before start() returns; an asynchronous one waits.
      next = dialled instanceof Promise ? await dialled : dialled;
    } catch {
      noteProblem("the socket could not be opened");
      schedule();
      return;
    }
    if (stopped) {
      try {
        next.close(1000, "stopped while dialling");
      } catch {
        // Already closed.
      }
      return;
    }
    socket = next;

    next.onOpen(() => {
      open = true;
      noteConnected();
      send({
        t: "hello",
        protocol: TUNNEL_PROTOCOL,
        boardId: options.boardId,
        build: options.build,
        secret: options.secret,
        rev: options.rev?.() ?? 0,
        at: now(),
      });
      clearBeat();
      beatTimer = setInterval(() => {
        send({ t: "beat", at: now() });
      }, heartbeatMs);
      beatTimer.unref?.();
    });

    next.onMessage(onFrame);

    let closed = false;
    const gone = () => {
      if (closed) return;
      closed = true;
      clearBeat();
      if (socket === next) socket = null;
      open = false;
      failNudges();
      if (stopped) return;
      schedule();
    };

    next.onClose(gone);
    next.onError(() => {
      noteProblem("the socket failed");
      gone();
    });
  }

  return {
    start() {
      if (!stopped && (socket || retryTimer)) return;
      stopped = false;
      void connect();
    },

    stop() {
      failNudges();
      stopped = true;
      clearBeat();
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      const current = socket;
      socket = null;
      open = false;
      try {
        current?.close(1000, "the local board is shutting down");
      } catch {
        // Already closed.
      }
    },

    notifyChange(rev) {
      send({ t: "rev", n: rev, at: now() });
    },

    nudge(move) {
      // The old keys stay first and whole: a cloud that predates this frame
      // ignores the new ones and still sends today's notification.
      send({
        t: "nudge",
        at: now(),
        ticketId: move.ticketId,
        title: move.title,
        from: move.from,
        to: move.to,
      });
    },

    async plannerQuestion(conversationId) {
      if (!open) throw new Error("Phone alert unavailable: cloud relay is disconnected");
      const id = `planner-${++nudgeSequence}`;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingNudges
            .get(id)
            ?.finish("Phone alert unavailable: cloud did not confirm push delivery");
        }, options.plannerQuestionTimeoutMs ?? 10_000);
        pendingNudges.set(id, {
          finish(error) {
            clearTimeout(timer);
            pendingNudges.delete(id);
            if (error) reject(new Error(error));
            else resolve();
          },
        });
        try {
          send({ t: "nudge", id, kind: "planner-question", conversationId, at: now() });
        } catch {
          pendingNudges.get(id)?.finish("Phone alert unavailable: cloud relay send failed");
        }
      });
    },

    announcePair(code, expiresAt) {
      if (!open) return false;
      send({ t: "pair", code, expiresAt });
      return true;
    },

    connected() {
      return open;
    },
  };
}
