import { randomBytes, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

/**
 * The local server can write files and run commands, so it is treated like a
 * shell: loopback only, host checked, origin checked, and a per-launch token on
 * every request. Anything less and a random web page can drive an agent inside
 * your repo.
 */

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export interface AuthOptions {
  token: string;
  port: number;
}

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

export function allowedOrigins(port: number): Set<string> {
  return new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
    "http://127.0.0.1:5173",
    "http://localhost:5173",
  ]);
}

export function createAuth({ token, port }: AuthOptions): MiddlewareHandler {
  const hosts = allowedHosts(port);
  const origins = allowedOrigins(port);

  return async (c, next) => {
    const host = c.req.header("host");
    if (host && !hosts.has(host)) {
      return c.json({ error: "unexpected host" }, 403);
    }

    // A programmatic client omits Origin; a browser always sends it.
    const origin = c.req.header("origin");
    if (origin && !origins.has(origin)) {
      return c.json({ error: "unexpected origin" }, 403);
    }

    // EventSource and the first page load can't set headers, so the token is
    // accepted from the query string too.
    const supplied = c.req.header("x-zelio-token") ?? c.req.query("t") ?? "";
    if (!sameSecret(supplied, token)) {
      return c.json({ error: "bad or missing token" }, 401);
    }

    await next();
  };
}
