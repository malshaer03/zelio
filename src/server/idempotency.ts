import type { Context, MiddlewareHandler } from "hono";

import type { IdempotencyRecord, ZelioDb } from "../db/db.js";
import type { AuthEnv } from "./auth.js";

/**
 * Writes are retried by phones on bad networks, so a retry must not create a
 * second ticket or a second comment. The first answer is kept under the
 * client's Idempotency-Key; a replay is the same status, headers and body.
 *
 * Tunnel writes must carry a key. Local writes may omit one while the SPA is
 * being migrated, but a local caller that sends one gets the same guarantee.
 */

const HEADER = "idempotency-key";
const MAX_KEY_LENGTH = 200;
const MAX_BODY_CHARS = 1024 * 1024;
const WINDOW_MS = 24 * 60 * 60 * 1_000;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

interface StoredAnswer {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const inFlight = new Map<string, true>();

function answerOf(record: IdempotencyRecord): StoredAnswer {
  return { status: record.status, headers: record.headers, body: record.body };
}

function replay(c: Context<AuthEnv>, answer: StoredAnswer): Response {
  return new Response(answer.status === 204 ? null : answer.body, {
    status: answer.status,
    headers: answer.headers,
  });
}

/** Response headers a replay needs; nothing else is kept. */
function keptHeaders(response: Response): Record<string, string> {
  const type = response.headers.get("content-type");
  return type ? { "content-type": type } : {};
}

export function createIdempotency(db: ZelioDb): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    if (!WRITE_METHODS.has(c.req.method)) {
      await next();
      return;
    }

    const principal = c.get("principal");
    const supplied = c.req.header(HEADER)?.trim() ?? "";
    if (!supplied) {
      if (principal.kind === "tunnel") {
        return c.json(
          {
            error: "writes over the tunnel need an Idempotency-Key header",
            code: "idempotency_key_required",
          },
          400,
        );
      }
      await next();
      return;
    }

    if (supplied.length > MAX_KEY_LENGTH) {
      return c.json(
        {
          error: `Idempotency-Key is limited to ${MAX_KEY_LENGTH} characters`,
          code: "invalid_key",
        },
        400,
      );
    }

    // A phone and the local browser can both use "abc"; they are different
    // clients and must not replay each other's answers.
    const scope = principal.kind === "tunnel" ? `tunnel:${principal.boardId}` : "local";
    const key = `${scope}:${supplied}`;
    const path = c.req.path;
    const method = c.req.method;

    const previous = db.getIdempotency(key);
    if (previous) {
      if (previous.method !== method || previous.path !== path) {
        return c.json(
          {
            error: "that Idempotency-Key was used for a different request",
            code: "idempotency_key_reused",
          },
          409,
        );
      }
      return replay(c, answerOf(previous));
    }

    if (inFlight.has(key)) {
      return c.json(
        { error: "a request with that Idempotency-Key is still running", code: "in_progress" },
        409,
      );
    }

    inFlight.set(key, true);
    try {
      await next();

      // A 5xx is an unknown outcome: caching it would turn a transient failure
      // into a permanent one for this key. The client is told to resolve it.
      if (c.res.status >= 500) return;

      let body = "";
      try {
        body = await c.res.clone().text();
      } catch {
        return;
      }
      if (body.length > MAX_BODY_CHARS) return;

      db.pruneIdempotency(new Date(Date.now() - WINDOW_MS).toISOString());
      db.saveIdempotency({
        key,
        method,
        path,
        status: c.res.status,
        headers: keptHeaders(c.res),
        body,
        created_at: new Date().toISOString(),
      });
    } finally {
      inFlight.delete(key);
    }
  };
}
