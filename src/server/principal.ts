/**
 * Who is making a request.
 *
 * The local browser is a "local" principal: it holds the shell token and is
 * allowed to do anything the board offers. A request that arrived over the
 * cloud tunnel is a "tunnel" principal: it was authenticated by the Worker,
 * never has the shell token, and may only use the routes below.
 *
 * The marker lives in a WeakMap keyed by the Request object, not in a header.
 * A network caller cannot reach app.fetch() with a marked Request, and there is
 * no header to spoof. The relay strips x-zelio-* headers before building the
 * Request, but the marker would still be the only thing the middleware trusts.
 */

export type Principal = { kind: "local" } | { kind: "tunnel"; boardId: string };

const tunnelRequests = new WeakMap<Request, Extract<Principal, { kind: "tunnel" }>>();

/** Marks a Request the tunnel client built in this process. */
export function markTunnelRequest(
  request: Request,
  principal: Extract<Principal, { kind: "tunnel" }>,
): Request {
  tunnelRequests.set(request, principal);
  return request;
}

export function tunnelPrincipalFor(request: Request): Principal | null {
  return tunnelRequests.get(request) ?? null;
}

export interface TunnelRoute {
  method: string;
  /** Matched against the pathname only; the query string is never part of a route. */
  path: RegExp;
}

/**
 * Deny by default. Everything the phone needs for the board, the ticket panel
 * and a new task is here; settings, cloud pairing, agent-token doors and the
 * event stream are not.
 */
export const TUNNEL_ROUTES: readonly TunnelRoute[] = [
  { method: "GET", path: /^\/api\/health$/ },
  { method: "GET", path: /^\/api\/me$/ },
  { method: "GET", path: /^\/api\/version$/ },
  { method: "GET", path: /^\/api\/snapshot$/ },

  { method: "GET", path: /^\/api\/tickets$/ },
  { method: "GET", path: /^\/api\/tickets\/[A-Za-z0-9_-]{1,80}$/ },
  { method: "GET", path: /^\/api\/tickets\/[A-Za-z0-9_-]{1,80}\/diff$/ },
  { method: "GET", path: /^\/api\/tickets\/[A-Za-z0-9_-]{1,80}\/merge$/ },
  { method: "POST", path: /^\/api\/tickets\/[A-Za-z0-9_-]{1,80}\/merge$/ },
  { method: "GET", path: /^\/api\/runs\/latest$/ },
  { method: "GET", path: /^\/api\/profiles$/ },
  { method: "GET", path: /^\/api\/workflows$/ },

  { method: "POST", path: /^\/api\/tickets$/ },
  { method: "POST", path: /^\/api\/tickets\/[A-Za-z0-9_-]{1,80}\/confirm$/ },
  { method: "POST", path: /^\/api\/tickets\/[A-Za-z0-9_-]{1,80}\/transition$/ },
  { method: "POST", path: /^\/api\/tickets\/[A-Za-z0-9_-]{1,80}\/comments$/ },
  { method: "POST", path: /^\/api\/attachments$/ },
  { method: "DELETE", path: /^\/api\/attachments$/ },

  { method: "GET", path: /^\/api\/orchestrator$/ },
  { method: "POST", path: /^\/api\/orchestrator\/intent$/ },
  { method: "POST", path: /^\/api\/orchestrator\/planner-question$/ },
  { method: "POST", path: /^\/api\/orchestrator\/messages$/ },
  { method: "PUT", path: /^\/api\/orchestrator\/plan$/ },
  { method: "POST", path: /^\/api\/orchestrator\/reset$/ },
  { method: "POST", path: /^\/api\/orchestrator\/confirmed$/ },
];

/** The pathname of a relayed path, or null if it is not a path we can route. */
export function tunnelPathname(path: string): string | null {
  if (!path.startsWith("/")) return null;
  try {
    return new URL(path, "http://relay.invalid").pathname;
  } catch {
    return null;
  }
}

export function tunnelAllows(method: string, path: string): boolean {
  const pathname = tunnelPathname(path);
  if (!pathname) return false;
  const verb = method.toUpperCase();
  return TUNNEL_ROUTES.some((route) => route.method === verb && route.path.test(pathname));
}

/** What `/api/me` tells the SPA it may render. */
export function capabilitiesFor(principal: Principal): string[] {
  if (principal.kind === "local") {
    return [
      "board:read",
      "board:write",
      "comment:write",
      "task:write",
      "config:write",
      "cloud:pair",
      "agent:run",
      "pr:merge",
      "issue:create",
      // A real shell on the Mac. The phone never gets one: the routes are not
      // in the allowlist below, and the panel hides itself without this.
      "terminal:write",
    ];
  }

  return ["board:read", "board:write", "comment:write", "task:write", "agent:run", "pr:merge"];
}
