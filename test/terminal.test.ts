import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { MAX_TERMINAL_SESSIONS } from "../src/limits.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { markTunnelRequest, TUNNEL_ROUTES } from "../src/server/principal.js";
import {
  TerminalLimitError,
  TerminalManager,
  type PtyProcess,
  type PtySpawn,
  type PtySpawnOptions,
} from "../src/server/terminals.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

/**
 * A stand-in for a real shell: it records what was typed, and the test decides
 * what it prints. No test spawns a process; the pty itself is node-pty's job
 * and only a person at the board can judge it.
 */
class FakePty implements PtyProcess {
  readonly written: string[] = [];
  readonly sizes: Array<[number, number]> = [];
  killed = false;
  private dataListeners: Array<(data: string) => void> = [];
  private exitListeners: Array<(event: { exitCode: number }) => void> = [];

  onData(listener: (data: string) => void): void {
    this.dataListeners.push(listener);
  }

  onExit(listener: (event: { exitCode: number }) => void): void {
    this.exitListeners.push(listener);
  }

  write(data: string): void {
    this.written.push(data);
  }

  resize(cols: number, rows: number): void {
    this.sizes.push([cols, rows]);
  }

  kill(): void {
    this.killed = true;
  }

  /** Pretend the shell printed something. */
  print(data: string): void {
    for (const listener of this.dataListeners) listener(data);
  }

  /** Pretend the shell ended on its own (`exit`, or a crash). */
  exit(code = 0): void {
    for (const listener of this.exitListeners) listener({ exitCode: code });
  }
}

function fakeSpawn() {
  const spawns: Array<{ options: PtySpawnOptions; pty: FakePty }> = [];
  const spawn: PtySpawn = (options) => {
    const pty = new FakePty();
    spawns.push({ options, pty });
    return pty;
  };
  return { spawn, spawns };
}

function setup(options: { root?: string; max?: number; shell?: string } = {}) {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const { spawn, spawns } = fakeSpawn();
  const root = options.root ?? "/repos/zelio";
  const terminals = new TerminalManager({
    root,
    spawn,
    shell: options.shell ?? "/bin/zsh",
    max: options.max,
  });
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    terminals,
    runtime: idleRuntime(),
  });
  return { db, token, app, terminals, spawns };
}

async function* idleEvents() {
  yield { type: "settled" as const };
  yield { type: "exit" as const, code: 0, stderr: "", timedOut: false };
}

function idleRuntime() {
  return {
    spawn() {
      return { aborted: false, abort() {}, events: idleEvents() };
    },
  };
}

function local(token: string, path: string, init: RequestInit = {}) {
  return new Request(`http://${HOST}${path}`, {
    ...init,
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      ...init.headers,
    },
  });
}

/** A request the tunnel client built in this process: the phone's credential. */
function tunnel(path: string, init: RequestInit = {}) {
  return markTunnelRequest(new Request(`http://${HOST}${path}`, init), {
    kind: "tunnel",
    boardId: "board-1",
  });
}

describe("the terminal manager", () => {
  it("starts a shell in the board's repo root and names it after the folder", () => {
    const { terminals, spawns } = setup();
    const terminal = terminals.create();

    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.options.cwd).toBe("/repos/zelio");
    expect(spawns[0]?.options.shell).toBe("/bin/zsh");
    expect(spawns[0]?.options.args).toEqual(["-i"]);
    expect(terminal.label).toBe("zsh zelio");
    expect(terminal.cwd).toBe("/repos/zelio");
    expect(terminal.exited).toBe(false);
  });

  it("replays output to a reattaching reader, then streams live bytes", () => {
    const { terminals, spawns } = setup();
    const terminal = terminals.create();
    spawns[0]?.pty.print("one\r\n");

    const events: string[] = [];
    const subscription = terminals.subscribe(terminal.id, (event) =>
      events.push(event.type === "data" ? event.data : `exit:${event.exitCode}`),
    );
    expect(subscription?.replay).toBe("one\r\n");
    expect(events).toEqual([]);

    spawns[0]?.pty.print("two\r\n");
    expect(events).toEqual(["two\r\n"]);
  });

  it("keeps a shell that exits on its own, with its last output", () => {
    const { terminals, spawns } = setup();
    const terminal = terminals.create();
    spawns[0]?.pty.print("$ exit\r\n");
    spawns[0]?.pty.exit(0);

    const [row] = terminals.list();
    expect(row?.id).toBe(terminal.id);
    expect(row?.exited).toBe(true);
    expect(row?.exitCode).toBe(0);
    const replay = terminals.subscribe(terminal.id, () => undefined);
    expect(replay).toMatchObject({ replay: "$ exit\r\n", exited: true, exitCode: 0 });
    // A dead shell takes no more input, and is not resurrected by typing.
    expect(terminals.write(terminal.id, "pwd\r")).toBe(false);
  });

  it("refuses past the cap and leaves the running shells alone", () => {
    const { terminals, spawns } = setup({ max: 2 });
    terminals.create();
    terminals.create();

    expect(() => terminals.create()).toThrow(TerminalLimitError);
    expect(terminals.list()).toHaveLength(2);
    expect(spawns).toHaveLength(2);
    expect(spawns.some(({ pty }) => pty.killed)).toBe(false);
  });

  it("makes room for a new shell by dropping dead rows, never a live one", () => {
    const { terminals, spawns } = setup({ max: 1 });
    const first = terminals.create();
    spawns[0]?.pty.exit(0);
    terminals.create();

    expect(terminals.list()).toHaveLength(1);
    expect(terminals.has(first.id)).toBe(false);
  });

  it("kills one shell and forgets its row", () => {
    const { terminals, spawns } = setup();
    const first = terminals.create();
    terminals.create();

    expect(terminals.kill(first.id)).toBe(true);
    expect(spawns[0]?.pty.killed).toBe(true);
    expect(terminals.has(first.id)).toBe(false);
    expect(terminals.list()).toHaveLength(1);
    expect(terminals.kill(first.id)).toBe(false);
  });
});

describe("the terminal routes", () => {
  it("serves the local principal and refuses the tunnel's shell access", async () => {
    const { app, token, spawns } = setup();
    const created = await app.request(
      local(token, "/api/terminals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(created.status).toBe(201);
    const body = (await created.json()) as { terminal: { id: string; label: string } };
    expect(body.terminal.label).toBe("zsh zelio");
    const id = body.terminal.id;

    // The local principal is served: list, input and resize all reach the shell.
    const listed = await app.request(local(token, "/api/terminals"));
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { max: number }).max).toBe(MAX_TERMINAL_SESSIONS);

    const input = await app.request(
      local(token, `/api/terminals/${id}/input`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: "pwd\r" }),
      }),
    );
    expect(input.status).toBe(200);
    expect(spawns[0]?.pty.written).toEqual(["pwd\r"]);

    const resized = await app.request(
      local(token, `/api/terminals/${id}/resize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cols: 120, rows: 40 }),
      }),
    );
    expect(resized.status).toBe(200);
    expect(spawns[0]?.pty.sizes.at(-1)).toEqual([120, 40]);

    // The phone is refused before any route body runs.
    for (const request of [
      tunnel(`/api/terminals/${id}/input`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: "pwd\r" }),
      }),
      tunnel(`/api/terminals/${id}/output`),
      tunnel("/api/terminals"),
      tunnel("/api/terminals", { method: "POST", body: "{}" }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one request per route, in order.
      const refused = await app.request(request);
      expect(refused.status).toBe(403);
    }
    expect(spawns[0]?.pty.written).toEqual(["pwd\r"]);
  });

  it("opens no terminal route over the tunnel", () => {
    for (const route of TUNNEL_ROUTES) {
      expect(route.path.source).not.toContain("terminals");
    }
  });

  it("answers a full panel with a refusal rather than a killed shell", async () => {
    const { app, token } = setup({ max: 1 });
    const first = await app.request(local(token, "/api/terminals", { method: "POST", body: "{}" }));
    expect(first.status).toBe(201);

    const second = await app.request(
      local(token, "/api/terminals", { method: "POST", body: "{}" }),
    );
    expect(second.status).toBe(409);
    expect((await second.json()) as { code: string }).toMatchObject({ code: "terminal_limit" });
  });

  it("removes a killed session's row", async () => {
    const { app, token } = setup();
    const created = await app.request(
      local(token, "/api/terminals", { method: "POST", body: "{}" }),
    );
    const id = ((await created.json()) as { terminal: { id: string } }).terminal.id;

    const killed = await app.request(local(token, `/api/terminals/${id}`, { method: "DELETE" }));
    expect(killed.status).toBe(200);
    expect(((await killed.json()) as { terminals: unknown[] }).terminals).toEqual([]);

    const again = await app.request(local(token, `/api/terminals/${id}`, { method: "DELETE" }));
    expect(again.status).toBe(404);
  });

  it("replays a session's scrollback as soon as a reader attaches", async () => {
    const { app, token, spawns } = setup();
    const created = await app.request(
      local(token, "/api/terminals", { method: "POST", body: "{}" }),
    );
    const id = ((await created.json()) as { terminal: { id: string } }).terminal.id;
    spawns[0]?.pty.print("zsh 5.9\r\n");

    const response = await app.request(local(token, `/api/terminals/${id}/output`));
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    const chunk = await reader?.read();
    await reader?.cancel();
    const text = new TextDecoder().decode(chunk?.value);
    expect(text).toContain("event: hello");
    expect(text).toContain("zsh 5.9");
  });

  it("ends a dead session's stream with its exit code", async () => {
    const { app, token, spawns } = setup();
    const created = await app.request(
      local(token, "/api/terminals", { method: "POST", body: "{}" }),
    );
    const id = ((await created.json()) as { terminal: { id: string } }).terminal.id;
    spawns[0]?.pty.print("$ exit\r\n");
    spawns[0]?.pty.exit(3);

    const response = await app.request(local(token, `/api/terminals/${id}/output`));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("event: hello");
    expect(text).toContain("event: exit");
    expect(text).toContain('"exitCode":3');
  });
});
