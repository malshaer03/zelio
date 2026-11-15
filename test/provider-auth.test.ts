import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import {
  ProviderKeyError,
  ProviderSignIns,
  SignInBusyError,
  saveProviderKey,
  type KeyDeps,
  type SignInDeps,
} from "../src/server/provider-auth.js";
import { markTunnelRequest } from "../src/server/principal.js";

const PORT = 7401;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

const made: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-provider-auth-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A pseudoterminal stand-in: the test decides what the CLI prints and when it exits. */
function fakePty() {
  let data: (text: string) => void = () => {};
  let exit: (event: { exitCode: number }) => void = () => {};
  const pty = {
    onData: (listener: (text: string) => void) => {
      data = listener;
    },
    onExit: (listener: (event: { exitCode: number }) => void) => {
      exit = listener;
    },
    write: () => {},
    resize: () => {},
    kill: () => exit({ exitCode: 1 }),
  };
  return {
    pty,
    print: (text: string) => data(text),
    exit: (exitCode: number) => exit({ exitCode }),
  };
}

const notSignedIn = async () => ({
  ok: false as const,
  message: "Claude Code is installed but not signed in.",
});

describe("provider sign-in", () => {
  it("runs the CLI's own login and reports its words when it exits without signing in", async () => {
    const terminal = fakePty();
    const spawn = vi.fn(() => terminal.pty);
    const signIns = new ProviderSignIns({
      resolve: async () => "/usr/local/bin/claude",
      spawn,
      checkAuth: notSignedIn,
    });

    expect(await signIns.start("claude")).toEqual({ state: "running" });
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({ shell: "/usr/local/bin/claude", args: ["auth", "login"] }),
    );
    terminal.print("\u001b[31mLogin cancelled.\u001b[0m\r\n");
    terminal.exit(1);

    await vi.waitFor(() =>
      expect(signIns.snapshot().claude).toEqual({ state: "failed", message: "Login cancelled." }),
    );
    expect(signIns.snapshot().codex).toEqual({ state: "idle" });
  });

  it("marks the row signed in only when the CLI's check passes after the exit", async () => {
    const terminal = fakePty();
    const signIns = new ProviderSignIns({
      resolve: async () => "/usr/local/bin/codex",
      spawn: () => terminal.pty,
      checkAuth: async () => ({ ok: true, method: "chatgpt" }),
    });

    await signIns.start("codex");
    terminal.exit(1);

    await vi.waitFor(() => expect(signIns.snapshot().codex).toEqual({ state: "idle" }));
  });

  it("refuses a second login while one runs, and stops a login nobody finishes", async () => {
    const terminal = fakePty();
    const signIns = new ProviderSignIns({
      resolve: async () => "/usr/local/bin/claude",
      spawn: () => terminal.pty,
      checkAuth: notSignedIn,
      timeoutMs: 60_000,
    });
    await signIns.start("claude");
    await expect(signIns.start("claude")).rejects.toBeInstanceOf(SignInBusyError);
    terminal.exit(1);
    await vi.waitFor(() => expect(signIns.snapshot().claude.state).toBe("failed"));

    const stalled = fakePty();
    const timed = new ProviderSignIns({
      resolve: async () => "/usr/local/bin/claude",
      spawn: () => stalled.pty,
      checkAuth: notSignedIn,
      timeoutMs: 10,
    });
    await timed.start("claude");
    await vi.waitFor(() =>
      expect(timed.snapshot().claude).toEqual({
        state: "failed",
        message: "Sign-in timed out before it finished. Try again.",
      }),
    );
  });

  it("says the CLI is missing rather than starting anything", async () => {
    const spawn = vi.fn();
    const signIns = new ProviderSignIns({ resolve: async () => null, spawn });

    expect(await signIns.start("codex")).toEqual({
      state: "failed",
      message: "Codex is not installed on this machine.",
    });
    expect(spawn).not.toHaveBeenCalled();
  });
  it("reports a spawn that throws as a failure with a message, and does not block the next start", async () => {
    const spawn = vi.fn(() => {
      throw new Error("posix_spawnp failed.");
    });
    const signIns = new ProviderSignIns({ resolve: async () => "/bin/claude", spawn });

    expect(await signIns.start("claude")).toEqual({
      state: "failed",
      message: "Could not start Claude Code sign-in: posix_spawnp failed.",
    });
    expect(signIns.snapshot().claude).toEqual({
      state: "failed",
      message: "Could not start Claude Code sign-in: posix_spawnp failed.",
    });

    // The failed spawn left no run behind, so the next start is tried, not refused as busy.
    const retry = await signIns.start("claude").catch((cause: unknown) => cause);
    expect(retry).not.toBeInstanceOf(SignInBusyError);
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});

describe("saving a provider key", () => {
  it("writes a pi key beside the other providers and keeps their entries", async () => {
    const file = join(tempDir(), "auth.json");
    writeFileSync(
      file,
      JSON.stringify({
        deepseek: { type: "api_key", key: "sk-old" },
        anthropic: { type: "oauth", access: "kept" },
      }),
    );

    await saveProviderKey("deepseek", "sk-new", { piAuthFile: file });

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      deepseek: { type: "api_key", key: "sk-new" },
      anthropic: { type: "oauth", access: "kept" },
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("creates pi's auth.json when pi has none yet", async () => {
    const file = join(tempDir(), "agent", "auth.json");

    await saveProviderKey("googleApiKey", "gemini-key", { piAuthFile: file });

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      google: { type: "api_key", key: "gemini-key" },
    });
  });

  it("refuses to overwrite a pi sign-in that is not an API key, and leaves the file alone", async () => {
    const file = join(tempDir(), "auth.json");
    const original = JSON.stringify({ openai: { type: "oauth", access: "kept" } });
    writeFileSync(file, original);

    await expect(
      saveProviderKey("piOpenAIKey", "sk-new", { piAuthFile: file }),
    ).rejects.toMatchObject({ status: 409 });
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it("refuses a pi auth file that is not a JSON object, rather than replacing it", async () => {
    const file = join(tempDir(), "auth.json");
    writeFileSync(file, "not json");

    await expect(
      saveProviderKey("deepseek", "sk-new", { piAuthFile: file }),
    ).rejects.toBeInstanceOf(ProviderKeyError);
    expect(readFileSync(file, "utf8")).toBe("not json");
  });

  it("hands a Codex key to codex login on stdin, never on the command line", async () => {
    const codex = vi.fn(async () => {});

    await saveProviderKey("openai", "sk-codex", { resolve: async () => "/bin/codex", codex });

    expect(codex).toHaveBeenCalledWith("/bin/codex", "sk-codex");
  });

  it("writes the Codex key to codex login's stdin and redacts it from a failure", async () => {
    const dir = tempDir();
    const captured = join(dir, "stdin.txt");
    const saves = join(dir, "save-codex");
    writeFileSync(saves, `#!/bin/sh\ncat > "${captured}"\nexit 0\n`, { mode: 0o755 });
    await saveProviderKey("openai", "sk-codex", { resolve: async () => saves });
    expect(readFileSync(captured, "utf8")).toBe("sk-codex\n");

    const fails = join(dir, "fail-codex");
    writeFileSync(fails, "#!/bin/sh\ncat >&2\nexit 1\n", { mode: 0o755 });
    const error = await saveProviderKey("openai", "sk-codex", { resolve: async () => fails }).catch(
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(ProviderKeyError);
    expect((error as Error).message).toBe("[key]");
  });
});

describe("provider auth routes", () => {
  function setup(keys: KeyDeps, signIn?: SignInDeps) {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      providerAuth: { keys, signIn },
    });
    return { app, token };
  }

  const local = (token: string) => ({
    host: HOST,
    origin: ORIGIN,
    "x-zelio-token": token,
    "content-type": "application/json",
  });

  it("refuses a sign-in or key save from a paired phone with 403", async () => {
    const file = join(tempDir(), "auth.json");
    const spawn = vi.fn();
    const { app } = setup({ piAuthFile: file }, { spawn, resolve: async () => "/bin/claude" });
    const phone = (path: string, body?: unknown) =>
      markTunnelRequest(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        { kind: "tunnel", boardId: "board" },
      );

    expect((await app.fetch(phone("/api/providers/claude/sign-in"))).status).toBe(403);
    expect((await app.fetch(phone("/api/providers/deepseek/key", { key: "sk-x" }))).status).toBe(
      403,
    );
    expect(spawn).not.toHaveBeenCalled();
    expect(() => readFileSync(file)).toThrow();
  });

  it("starts a local sign-in and answers with its state", async () => {
    const terminal = fakePty();
    const { app, token } = setup(
      { piAuthFile: join(tempDir(), "auth.json") },
      { spawn: () => terminal.pty, resolve: async () => "/bin/claude", checkAuth: notSignedIn },
    );

    const response = await app.request(`${ORIGIN}/api/providers/claude/sign-in`, {
      method: "POST",
      headers: local(token),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ signIn: { state: "running" } });
  });

  it("answers an unknown provider with 404 and never a sign-in", async () => {
    const { app, token } = setup({ piAuthFile: join(tempDir(), "auth.json") });

    const response = await app.request(`${ORIGIN}/api/providers/pi/sign-in`, {
      method: "POST",
      headers: local(token),
    });

    expect(response.status).toBe(404);
  });

  it("saves a local key and never sends it back, and rejects a key with spaces", async () => {
    const file = join(tempDir(), "auth.json");
    const { app, token } = setup({ piAuthFile: file });
    const url = `${ORIGIN}/api/providers/deepseek/key`;

    const bad = await app.request(url, {
      method: "POST",
      headers: local(token),
      body: JSON.stringify({ key: "sk one" }),
    });
    expect(bad.status).toBe(400);

    const saved = await app.request(url, {
      method: "POST",
      headers: local(token),
      body: JSON.stringify({ key: "sk-deepseek-123" }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.text()).not.toContain("sk-deepseek-123");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      deepseek: { type: "api_key", key: "sk-deepseek-123" },
    });
  });
});
