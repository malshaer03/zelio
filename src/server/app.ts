import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { ZelioDb, BoardEvent } from "../db/db.js";
import { TransitionError, type State } from "../db/lifecycle.js";
import { createAuth } from "./auth.js";

export interface AppOptions {
  db: ZelioDb;
  token: string;
  port: number;
  /** Directory holding the built web app. Missing in tests and in `vite dev`. */
  webRoot?: string;
}

const BOARD_COLUMNS: readonly State[] = ["todo", "in_progress", "blocked", "review", "done"];

export function createApp({ db, token, port, webRoot }: AppOptions) {
  const app = new Hono();
  const auth = createAuth({ token, port });

  app.onError((error, c) => {
    if (error instanceof TransitionError) {
      return c.json({ error: error.message, from: error.from, to: error.to }, 409);
    }
    return c.json({ error: error.message }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true, columns: BOARD_COLUMNS }));

  app.use("/api/*", auth);

  app.get("/api/tickets", (c) => c.json({ tickets: db.listTickets() }));

  app.get("/api/tickets/:id", (c) => {
    const ticket = db.getTicket(c.req.param("id"));
    if (!ticket) return c.json({ error: "no such ticket" }, 404);
    return c.json({ ticket, comments: db.listComments(ticket.id) });
  });

  app.get("/api/events", auth, (c) =>
    streamSSE(c, async (stream) => {
      let closed = false;
      const unsubscribe = db.onChange((event: BoardEvent) => {
        if (closed) return;
        void stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
      });

      stream.onAbort(() => {
        closed = true;
        unsubscribe();
      });

      await stream.writeSSE({ event: "hello", data: JSON.stringify({ ok: true }) });

      // Keep the connection open; stream.onAbort is what ends it.
      for (;;) {
        // A heartbeat every 15s; the awaits are the point, not a mistake.
        // oxlint-disable-next-line no-await-in-loop
        await stream.sleep(15_000);
        if (closed) return;
        // oxlint-disable-next-line no-await-in-loop
        await stream.writeSSE({ event: "ping", data: "{}" });
      }
    }),
  );

  // Programmatic surface. The board has no creation UI in M1; the orchestrator
  // and the tests are the only callers.
  app.post("/api/tickets", async (c) => {
    const body = await c.req.json<{ title?: string }>().catch(() => ({}) as { title?: string });
    if (!body.title?.trim()) return c.json({ error: "title is required" }, 400);
    const ticket = db.createTicket({ title: body.title.trim() });
    return c.json({ ticket }, 201);
  });

  app.post("/api/tickets/:id/confirm", (c) => {
    const ticket = db.confirmTicket(c.req.param("id"));
    return c.json({ ticket });
  });

  app.post("/api/tickets/:id/transition", async (c) => {
    const body = await c.req
      .json<Record<string, unknown>>()
      .catch(() => ({}) as Record<string, unknown>);
    const to = body.to;
    if (typeof to !== "string") return c.json({ error: "to is required" }, 400);
    const ticket = db.transition(c.req.param("id"), to as State, {
      blocker_kind: (body.blocker_kind as never) ?? null,
      blocker_reason: (body.blocker_reason as never) ?? null,
      blocker_unblock: (body.blocker_unblock as never) ?? null,
    });
    return c.json({ ticket });
  });

  // Static app. index.html is served without the token: a page navigation
  // can't carry a header, and the app strips `?t=` from the URL on first load,
  // so gating the document turns every reload into a 401 wall. The document
  // holds no data; every /api/* call below still requires the token.
  if (webRoot) {
    app.get("/", async (c) => {
      const html = await readFile(join(webRoot, "index.html"), "utf8");
      return c.html(html);
    });

    app.get("/assets/*", async (c) => {
      const path = c.req.path.replace(/^\/+/, "");
      const file = await readFileSafe(join(webRoot, path));
      if (!file) return c.notFound();
      return c.body(file.body, 200, { "content-type": file.type });
    });
  }

  return app;
}

const TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  woff2: "font/woff2",
};

async function readFileSafe(path: string): Promise<{ body: ArrayBuffer; type: string } | null> {
  // Reject traversal before touching the disk.
  if (path.includes("..")) return null;
  try {
    const buffer = await readFile(path);
    const ext = path.split(".").pop() ?? "";
    const bytes = new Uint8Array(buffer);
    return { body: bytes.buffer as ArrayBuffer, type: TYPES[ext] ?? "application/octet-stream" };
  } catch {
    return null;
  }
}
