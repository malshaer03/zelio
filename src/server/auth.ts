import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";

import { tunnelAllows, tunnelPrincipalFor, type Principal } from "./principal.js";

/**
 * The local server can write files and run commands, so it is treated like a
 * shell: loopback only, host checked, origin checked, and a per-launch token on
 * every request. Anything less and a random web page can drive an agent inside
 * your repo.
 */

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * The token outlives the process. A fresh one per launch meant every restart
 * killed the tab you already had open, and since `?t=` is stripped from the URL
 * on first load, there was no way back short of restarting again. The file sits
 * beside the database, so anything that can read it can already read every
 * ticket — the thing this defends against is a web page, and a web page cannot
 * read local files.
 */
export function loadOrCreateToken(dir: string): string {
  const file = join(dir, "token");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    // First run: no token on disk yet.
  }

  const token = generateToken();
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  // `mode` is ignored when the file already exists, so set it explicitly.
  chmodSync(file, 0o600);
  return token;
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

/** Hono context shared by every route that needs to know who is calling. */
export interface AuthEnv {
  Variables: {
    principal: Principal;
  };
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

export function createAuth({ token, port }: AuthOptions): MiddlewareHandler<AuthEnv> {
  const hosts = allowedHosts(port);
  const origins = allowedOrigins(port);

  return async (c, next) => {
    // The tunnel client is in this process and marked its own Request. It has
    // no shell token and cannot fake host/origin; the marker is the credential,
    // and the route allowlist is the authority. Nothing here reads x-zelio-*.
    const tunnel = tunnelPrincipalFor(c.req.raw);
    if (tunnel) {
      if (!tunnelAllows(c.req.method, c.req.path)) {
        return c.json({ error: "not available over the tunnel", code: "forbidden" }, 403);
      }
      c.set("principal", tunnel);
      await next();
      return;
    }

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

    c.set("principal", { kind: "local" });
    await next();
  };
}
