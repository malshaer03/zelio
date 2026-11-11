import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { markTunnelRequest } from "../src/server/principal.js";
import { TerminalManager, type TerminalSession } from "../src/server/terminal.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

/** A run that settles immediately, so createApp never spawns a harness. */
function idleRuntime(): AgentRuntime {
  return {
    spawn() {
      return {
        aborted: false,
        abort() {},
        events: (async function* () {
          yield { type: "settled" as const };
          yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
        })(),
      };
    },
  };
}

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`http://${HOST}${path}`, {
    ...init,
    headers: {
      host: HOST,
      origin: ORIGIN,
      ...init.headers,
    },
  });
}

/**
 * The output stream as a test reads it: SSE frames decoded into one growing
 * string, so a wait can be expressed as "the shell said this" rather than as a
 * fixed number of milliseconds.
 */
interface Output {
  text(): string;
  waitFor(fragment: string, what: string): Promise<void>;
  close(): Promise<void>;
}

function openOutput(app: ReturnType<typeof createApp>, request_: Request): Promise<Response> {
  // app.request is typed as Response | Promise<Response>; the streamed route is
  // the async shape, and the test always awaits it either way.
  return Promise.resolve(app.request(request_));
}

async function readOutput(
  app: ReturnType<typeof createApp>,
  token: string,
  id: string,
): Promise<Output> {
  const controller = new AbortController();
  const response = await openOutput(
    app,
    request(`/api/terminal/sessions/${id}/output`, {
      headers: { "x-zelio-token": token },
      signal: controller.signal,
    }),
  );
  if (response.status !== 200 || !response.body) {
    throw new Error(`the output stream refused (${response.status})`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";

  const pump = (async () => {
    try {
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop
        const chunk = await reader.read();
        if (chunk.done) return;
        text += decoder.decode(chunk.value, { stream: true });
      }
    } catch {
      // The reader was cancelled at the end of the test.
    }
  })();

  return {
    text: () => text,
    async waitFor(fragment, what) {
      await vi.waitFor(
        () => {
          if (!text.includes(fragment)) throw new Error(`never saw ${what}`);
        },
        { timeout: 15_000, interval: 20 },
      );
    },
    async close() {
      controller.abort();
      await reader.cancel().catch(() => undefined);
      await pump;
    },
  };
}

function setup(root: string) {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  // A real pty: the point of these tests is that the shell is a shell.
  const terminals = new TerminalManager({ root, shell: "/bin/sh" });
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    runtime: idleRuntime(),
    terminals,
  });
  return { db, token, app, terminals };
}

async function createSession(
  app: ReturnType<typeof createApp>,
  token: string,
): Promise<TerminalSession> {
  const response = await app.request(
    request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-zelio-token": token },
      body: JSON.stringify({ cols: 80, rows: 24 }),
    }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { session: TerminalSession };
  return body.session;
}

async function type(
  app: ReturnType<typeof createApp>,
  token: string,
  id: string,
  data: string,
): Promise<Response> {
  return app.request(
    request(`/api/terminal/sessions/${id}/input`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-zelio-token": token },
      body: JSON.stringify({ data }),
    }),
  );
}

describe("the terminal panel's shells", () => {
  let root: string;
  let app: ReturnType<typeof createApp>;
  let token: string;
  let terminals: TerminalManager;
  const open: Output[] = [];

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "zelio-terminal-")));
    ({ app, token, terminals } = setup(root));
  });

  afterEach(async () => {
    // oxlint-disable-next-line no-await-in-loop
    for (const output of open) await output.close();
    open.length = 0;
    terminals.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  async function attach(id: string): Promise<Output> {
    const output = await readOutput(app, token, id);
    open.push(output);
    return output;
  }

  it("starts a shell in the repo root, which says so when asked", async () => {
    const session = await createSession(app, token);
    expect(session.cwd).toBe(root);
    expect(session.exited).toBe(false);

    const output = await attach(session.id);
    await type(app, token, session.id, "pwd\r");
    await output.waitFor(root, "pwd reporting the repo root");
  });

  it("delivers one session's output to that session only", async () => {
    const first = await createSession(app, token);
    const second = await createSession(app, token);
    const firstOut = await attach(first.id);
    const secondOut = await attach(second.id);

    const typed = await type(app, token, first.id, "printf hello-marker\r");
    expect(typed.status).toBe(204);
    await firstOut.waitFor("hello-marker", "the first shell printing the marker");

    // The second shell has been running just as long; if the bytes were shared
    // it would have them by now.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(secondOut.text()).not.toContain("hello-marker");
  });

  it("tells the shell its new window size after a resize", async () => {
    const session = await createSession(app, token);
    const output = await attach(session.id);

    const resized = await app.request(
      request(`/api/terminal/sessions/${session.id}/resize`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-zelio-token": token },
        body: JSON.stringify({ cols: 100, rows: 40 }),
      }),
    );
    expect(resized.status).toBe(200);

    await type(app, token, session.id, "stty size\r");
    await output.waitFor("40 100", "stty reporting the new rows and columns");
  });

  it("leaves an interrupted shell able to run the next command", async () => {
    const session = await createSession(app, token);
    const output = await attach(session.id);

    // No echo: the typed command would otherwise be the only place the marker
    // appears, and the test would pass without the shell ever running it.
    await type(app, token, session.id, "stty -echo\r");
    await new Promise((resolve) => setTimeout(resolve, 300));

    await type(app, token, session.id, "sleep 30\r");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await type(app, token, session.id, "\x03");
    await type(app, token, session.id, "printf AFTER-INTERRUPT\r");

    await output.waitFor("AFTER-INTERRUPT", "a command running after Ctrl-C");
  });

  it("answers a write to a deleted session instead of hanging", async () => {
    const session = await createSession(app, token);
    const output = await attach(session.id);
    await type(app, token, session.id, "printf before-delete\r");
    await output.waitFor("before-delete", "the shell before it was deleted");

    const deleted = await app.request(
      request(`/api/terminal/sessions/${session.id}`, {
        method: "DELETE",
        headers: { "x-zelio-token": token },
      }),
    );
    expect(deleted.status).toBe(204);
    expect(terminals.get(session.id)).toBeNull();

    const late = await type(app, token, session.id, "printf after-delete\r");
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect(late.status).toBeLessThan(500);

    const gone = await app.request(
      request(`/api/terminal/sessions/${session.id}`, {
        method: "DELETE",
        headers: { "x-zelio-token": token },
      }),
    );
    expect(gone.status).toBe(404);
  });

  it("keeps provider status and native login local and rejects invalid inputs without launching", async () => {
    const before = terminals.list().length;
    const tunnelStatus = await app.request(
      markTunnelRequest(request("/api/providers"), { kind: "tunnel", boardId: "board-1" }),
    );
    expect(tunnelStatus.status).toBe(403);
    const tunnelLogin = await app.request(
      markTunnelRequest(
        request("/api/providers/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "codex", method: "account" }),
        }),
        { kind: "tunnel", boardId: "board-1" },
      ),
    );
    expect(tunnelLogin.status).toBe(403);
    for (const payload of [
      { id: "unknown", method: "api-key" },
      { id: "pi", method: "account" },
    ]) {
      const invalid = await app.request(
        request("/api/providers/login", {
          method: "POST",
          headers: { "content-type": "application/json", "x-zelio-token": token },
          body: JSON.stringify(payload),
        }),
      );
      expect(invalid.status).toBe(400);
    }
    expect(terminals.list()).toHaveLength(before);
  });

  it("never gives the phone a shell", async () => {
    const phone = markTunnelRequest(request("/api/terminal/sessions", { method: "POST" }), {
      kind: "tunnel",
      boardId: "board-1",
    });
    const created = await app.request(phone);
    expect(created.status).toBe(403);

    // Even with a local session to point at, the phone cannot read its screen.
    const session = await createSession(app, token);
    const streamed = await app.request(
      markTunnelRequest(request(`/api/terminal/sessions/${session.id}/output`), {
        kind: "tunnel",
        boardId: "board-1",
      }),
    );
    expect(streamed.status).toBe(403);
    expect(terminals.list().length).toBe(1);
  });
});
