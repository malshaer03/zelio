import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { readRepoName } from "../repo/index.js";
import { DEFAULT_API_URL, resolveConfig, type CloudConfig } from "./config.js";
import {
  defaultCredentialsPath,
  isExpiring,
  loadCredentials,
  saveCredentials,
  type Credentials,
} from "./credentials.js";
import { refreshCredentials } from "./token.js";

/**
 * The cloud knows which board this is, never what is on it.
 *
 * A board is identified by one hash: sha256 of its git remote. The URL itself
 * never leaves the machine — a remote can carry a token in its userinfo, and
 * the cloud only has to answer "which repo is this". The only other thing in
 * a registration is the repo directory name, and the only thing a heartbeat
 * moves is `last_seen_at`.
 *
 * Registration and presence are best-effort on purpose. The local board is
 * the product; a cloud that is down, logged out, or misconfigured must never
 * delay startup or a ticket run. Every failure is logged once and retried on
 * the next beat.
 */

export const HEARTBEAT_INTERVAL_MS = 60_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const MAX_NAME_LENGTH = 120;

/**
 * Where a board runs, for telling two checkouts of one repo apart in the board
 * list: the machine's name without the mDNS suffix, and the folder's last path
 * segment. Never the full path, which carries the home directory.
 */
export function boardPlace(
  root: string,
  machineName: string = hostname(),
): { machine: string | null; folder: string | null } {
  const machine = machineName
    .replace(/\.local$/i, "")
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  const folder = basename(resolve(root)).trim().slice(0, MAX_NAME_LENGTH);
  return { machine: machine || null, folder: folder || null };
}

/** The board id kept in `.zelio/board.json`, so a restart checks into the same board. */
export interface BoardState {
  boardId: string;
  remoteKey: string | null;
  registeredAt: string;
}

/**
 * The per-board tunnel secret. It is generated once beside the board state and
 * never leaves the machine except inside the WSS hello frame. The DO stores
 * only its hash; a second Mac with a different secret is refused.
 */
export function loadOrCreateTunnelSecret(dir: string): string {
  const file = join(dir, "tunnel-secret");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    // First run.
  }

  const secret = randomBytes(32).toString("base64url");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return secret;
}

export function readBoardState(file: string): BoardState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.boardId !== "string" || record.boardId.length === 0) return null;

  return {
    boardId: record.boardId,
    remoteKey: typeof record.remoteKey === "string" ? record.remoteKey : null,
    registeredAt: typeof record.registeredAt === "string" ? record.registeredAt : "",
  };
}

/** Atomic, so a crash mid-write leaves the previous id rather than half a file. */
export function writeBoardState(file: string, state: BoardState): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });

  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  chmodSync(file, 0o600);
}

/** The API's refusal, kept typed so a 404 can mean "register again". */
export class BoardApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null) {
    super(`the cloud answered ${status}${code ? ` (${code})` : ""}`);
    this.name = "BoardApiError";
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  apiUrl: string;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}

interface RequestContext extends RequestOptions {
  config: CloudConfig;
  credentials: Credentials;
  credentialsFile: string;
}

interface BoardResponse {
  board?: { id?: unknown };
}

async function request(
  options: RequestOptions,
  accessToken: string,
  method: "GET" | "POST",
  path: string,
  body: unknown,
): Promise<unknown> {
  let response: Response;
  try {
    response = await options.fetchImpl(`${options.apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (cause) {
    throw new Error(`could not reach the cloud at ${options.apiUrl}`, { cause });
  }

  if (!response.ok) {
    let code: string | null = null;
    try {
      const payload = (await response.json()) as { code?: unknown } | null;
      if (typeof payload?.code === "string") code = payload.code;
    } catch {
      // A non-JSON error is still an error; the status is the useful part.
    }
    throw new BoardApiError(response.status, code);
  }

  return await response.json().catch(() => null);
}

async function refresh(context: RequestContext): Promise<Credentials> {
  const next = await refreshCredentials(context.config, context.credentials, context.fetchImpl);
  saveCredentials(next, context.credentialsFile);
  context.credentials = next;
  return next;
}

/**
 * One authenticated call, refreshed once if the stored access token has
 * expired or the API says it did. Refreshing writes the rotated refresh token
 * before the retry, so a crash cannot strand the previous one.
 */
async function call<T>(
  context: RequestContext,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  let credentials = isExpiring(context.credentials) ? await refresh(context) : context.credentials;

  try {
    return (await request(context, credentials.accessToken, method, path, body)) as T;
  } catch (error) {
    if (!(error instanceof BoardApiError) || error.status !== 401) throw error;

    credentials = await refresh(context);
    return (await request(context, credentials.accessToken, method, path, body)) as T;
  }
}

function boardIdOf(payload: unknown): string {
  const id = (payload as BoardResponse | null)?.board?.id;
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("the cloud returned a registration without a board id");
  }
  return id;
}

export interface BoardPresenceOptions {
  /** The repo the board belongs to. */
  root: string;
  /** The board's `.zelio` directory; the board id is kept in `board.json`. */
  zelioDir: string;
  /** API base URL. Defaults to ZELIO_API_URL, then the documented local API. */
  apiUrl?: string;
  /** Defaults to `~/.config/zelio/credentials.json` (or XDG_CONFIG_HOME). */
  credentialsFile?: string;
  /** How often to check in. A minute by default; tests use a few milliseconds. */
  intervalMs?: number;
  requestTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  log?: Pick<Console, "log" | "warn">;
}

export interface BoardPresence {
  /** Starts the background loop. Returns immediately; the first check-in is async. */
  start(): void;
  /** Stops the loop. No final request: the board going stale is the signal. */
  stop(): void;
  /** One full check-in, for tests and for a manual retry. Never throws. */
  checkIn(): Promise<void>;
}

type PresenceStatus = "unknown" | "off" | "error" | "live";

/**
 * The public surface the CLI starts beside the local server. The returned
 * object never blocks the caller: `start()` schedules work and returns.
 */
export function createBoardPresence(options: BoardPresenceOptions): BoardPresence {
  const env = options.env ?? process.env;
  const log = options.log ?? console;
  const fetchImpl = options.fetchImpl ?? fetch;
  const credentialsFile = options.credentialsFile ?? defaultCredentialsPath(env);
  // The login remembers the API it came from; a bare ZELIO_API_URL is only an
  // override. Reading the file here keeps the default URL honest even when the
  // shell exports nothing.
  const apiUrl = (
    options.apiUrl ??
    env.ZELIO_API_URL ??
    loadCredentials(credentialsFile)?.apiUrl ??
    DEFAULT_API_URL
  ).replace(/\/+$/, "");
  const intervalMs = options.intervalMs ?? HEARTBEAT_INTERVAL_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const stateFile = join(options.zelioDir, "board.json");

  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;
  let status: PresenceStatus = "unknown";
  let knownBoardId: string | null = null;
  let identity: Promise<{ name: string }> | null = null;

  /**
   * Asked once: the repo does not change identity while the server runs. The
   * name is the directory the person opened, which is also what the dashboard
   * should say; for a linked worktree, `readRepoName` gives the main checkout.
   */
  const identityFor = () =>
    (identity ??= (async () => {
      const repoName = await readRepoName(options.root);
      const name = repoName.trim().slice(0, MAX_NAME_LENGTH);
      return { name: name || basename(resolve(options.root)) || "board" };
    })());

  const noteOff = () => {
    if (status === "off") return;
    status = "off";
    log.log("  Board presence is off; run `zelio login` to show this board in the cloud.");
  };

  const noteLive = (name: string) => {
    if (status === "live") return;
    status = "live";
    log.log(`  Board presence: ${name} is live in the cloud.`);
  };

  const noteError = (error: unknown) => {
    if (status === "error") return;
    status = "error";
    const message = error instanceof Error ? error.message.slice(0, 300) : "the check-in failed";
    log.warn(`  Board presence: ${message}. Retrying in the background.`);
  };

  /**
   * The id this folder registered. A state written with a remote key comes
   * from builds that let the API merge every clone and worktree of one repo
   * into a single board; it is not reused, so this folder gets its own.
   */
  const savedBoardId = (): string | null => {
    const saved = readBoardState(stateFile);
    if (!saved || saved.remoteKey !== null) return null;
    return saved.boardId;
  };

  const remember = (boardId: string) => {
    knownBoardId = boardId;
    writeBoardState(stateFile, {
      boardId,
      remoteKey: null,
      registeredAt: new Date().toISOString(),
    });
  };

  /**
   * One folder, one board. Two clones or worktrees of the same repo are two
   * boards with two histories, so the board is found by the id saved in this
   * folder's `.zelio/`, never by the repo's remote: registering with a remote
   * key would let the API upsert every checkout of a repo into one row, and
   * their check-ins and relays would cross. A saved id is checked first and
   * only re-registered when the board is gone.
   */
  async function ensureRegistered(context: RequestContext, name: string): Promise<void> {
    const saved = savedBoardId();
    if (saved) {
      try {
        await call(context, "GET", `/v1/boards/${saved}`);
        knownBoardId = saved;
        return;
      } catch (error) {
        if (!(error instanceof BoardApiError) || error.status !== 404) throw error;
      }
    }

    // An API from before machine and folder existed drops the unknown keys.
    const payload = await call<unknown>(context, "POST", "/v1/boards", {
      name,
      remoteKey: null,
      ...boardPlace(options.root),
    });
    remember(boardIdOf(payload));
  }

  async function checkIn(): Promise<void> {
    if (inFlight) return;
    inFlight = true;

    try {
      const stored = loadCredentials(credentialsFile);
      // `resolveConfig` can only build an issuer/client pair from something the
      // login wrote down; an anonymous board simply stays local.
      if (!stored?.issuer || !stored.clientId) {
        noteOff();
        return;
      }

      const context: RequestContext = {
        config: resolveConfig(
          {
            issuer: stored.issuer,
            clientId: stored.clientId,
            resource: stored.resource,
          },
          env,
        ),
        credentials: stored,
        credentialsFile,
        apiUrl,
        timeoutMs: requestTimeoutMs,
        fetchImpl,
      };

      const { name } = await identityFor();

      if (!knownBoardId) await ensureRegistered(context, name);

      try {
        await call(context, "POST", `/v1/boards/${knownBoardId}/heartbeat`);
      } catch (error) {
        // The board was deleted (or this .zelio came from another account).
        // Re-register once in the same beat rather than waiting a minute.
        if (!(error instanceof BoardApiError) || error.status !== 404) throw error;
        knownBoardId = null;
        await ensureRegistered(context, name);
        await call(context, "POST", `/v1/boards/${knownBoardId}/heartbeat`);
      }

      noteLive(name);
    } catch (error) {
      noteError(error);
    } finally {
      inFlight = false;
    }
  }

  return {
    start() {
      if (timer) return;
      // Deliberately not awaited: a slow or absent cloud must not delay the
      // local board. The interval is unref'd so it never keeps the process up.
      void checkIn();
      timer = setInterval(() => {
        void checkIn();
      }, intervalMs);
      timer.unref();
    },

    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    },

    checkIn,
  };
}
