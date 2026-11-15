/**
 * The shells behind the docked terminal panel.
 *
 * A session is a real pseudoterminal running an interactive shell in the
 * board's repo root. It is never started in a ticket's worktree: the panel is
 * the person's own window on the repo, and a run's checkout is not theirs to
 * type in.
 *
 * The process outlives the page. Closing the panel or reloading the tab only
 * drops the reader, so reopening reattaches to the same shell and replays what
 * it has printed so far. A shell that exits (`exit`, or a crash) keeps its row
 * and its last output instead of vanishing, so the panel can say "exited"
 * rather than pretend it is still reconnecting.
 *
 * Only the local principal may reach these routes. Nothing here is in
 * TUNNEL_ROUTES, and the routes additionally refuse a tunnel principal, so a
 * phone has no way to get a shell.
 */
import { randomBytes } from "node:crypto";
import { accessSync, chmodSync, constants, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";

import type * as NodePty from "node-pty";

/** One session as the panel and the routes describe it. */
export interface TerminalSession {
  id: string;
  /** The shell's file name, e.g. `zsh`. */
  shell: string;
  /** The board's repo root. Every session starts here. */
  cwd: string;
  /** `<shell> <folder>` — the label the panel's session list shows. */
  label: string;
  cols: number;
  rows: number;
  /** The shell ended, but its last output is still readable. */
  exited: boolean;
  exitCode: number | null;
}

/** What a reader hears: bytes to draw, or the shell's ending. */
export type TerminalEvent =
  | { type: "data"; data: string }
  | { type: "exit"; exitCode: number | null };

export type TerminalListener = (event: TerminalEvent) => void;

/** The part of node-pty this manager uses, so a test can stand in for it. */
export interface PtyProcess {
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface PtySpawnOptions {
  shell: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

export type PtySpawn = (options: PtySpawnOptions) => PtyProcess;

/** The panel asked for more sessions than the cap allows. */
export class TerminalLimitError extends Error {
  constructor(readonly max: number) {
    super(`the panel already holds ${max} sessions`);
    this.name = "TerminalLimitError";
  }
}

/** The id names no live session: either it never existed or it was deleted. */
export class NoSuchTerminalError extends Error {
  constructor(readonly id: string) {
    super(`no session ${id}`);
    this.name = "NoSuchTerminalError";
  }
}

/** The shell ended, so its row stays readable but nothing can be typed into it. */
export class TerminalExitedError extends Error {
  constructor(readonly id: string) {
    super(`session ${id} has exited`);
    this.name = "TerminalExitedError";
  }
}

export interface TerminalOptions {
  /** The board's repo root; every shell starts here. */
  root: string;
  /** Injected in tests so no real shell is spawned. */
  spawn?: PtySpawn;
  /** Defaults to the person's own shell, then `/bin/sh`. */
  shell?: string;
  /** Defaults to `MAX_TERMINAL_SESSIONS`. */
  max?: number;
}

/**
 * A person needs a handful of shells at most (git in one, tests in another,
 * a stray `curl` in a third). The cap keeps a stuck key from filling memory
 * and makes the refusal a sentence rather than a dead tab.
 */
export const MAX_TERMINAL_SESSIONS = 8;

/** How much output a reattaching reader replays. Older bytes are dropped. */
const MAX_REPLAY_CHARS = 200_000;

export const DEFAULT_TERMINAL_COLS = 80;
export const DEFAULT_TERMINAL_ROWS = 24;
export const MAX_TERMINAL_COLS = 500;
export const MAX_TERMINAL_ROWS = 300;
/** The smallest pty that still fits a prompt; anything smaller is a mistake. */
export const MIN_TERMINAL_COLS = 2;
export const MIN_TERMINAL_ROWS = 2;

const require = createRequire(import.meta.url);

/**
 * node-pty is loaded only when a real shell starts. Tests inject a spawn
 * function, so the native module is never loaded there — and the board still
 * boots, builds and type-checks on a machine whose node-pty did not build.
 */
function loadNodePty(): typeof NodePty {
  return require("node-pty") as typeof NodePty;
}

/**
 * npm publishes node-pty's prebuilt spawn helper without the executable bit, so
 * the first `pty.spawn` fails with `posix_spawnp failed` on a clean install.
 * Restore the bit once, before any session starts. A build from source has no
 * helper, and Windows has no posix helper at all; both are fine.
 */
function repairSpawnHelper(): void {
  if (process.platform === "win32") return;
  try {
    const root = dirname(dirname(require.resolve("node-pty")));
    const helper = join(root, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
    const mode = statSync(helper).mode;
    if ((mode & 0o111) === 0) chmodSync(helper, mode | 0o755);
  } catch {
    // No prebuilds: the source build is what was installed.
  }
}

/** An executable file, or nothing. The shell is named by the person's env. */
function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function defaultShell(): string {
  const own = process.env.SHELL?.trim();
  if (own && isExecutable(own)) return own;
  return process.platform === "win32" ? "powershell.exe" : "/bin/sh";
}

/** The env a pty gets: this process's own, with TERM set rather than guessed. */
export function ptyEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  env.TERM = "xterm-256color";
  env.ZELIO_TERMINAL = "1";
  return env;
}

/** The default pty: node-pty under a real pseudoterminal. */
export function spawnPty(options: PtySpawnOptions): PtyProcess {
  repairSpawnHelper();
  const pty = loadNodePty();
  return pty.spawn(options.shell, options.args, {
    name: "xterm-256color",
    cols: options.cols,
    rows: options.rows,
    cwd: options.cwd,
    env: options.env,
  });
}

interface LiveTerminal {
  session: TerminalSession;
  pty: PtyProcess;
  /** Recent output, so a reattaching reader sees the screen it left. */
  replay: string;
  listeners: Set<TerminalListener>;
}

export class TerminalManager {
  private readonly terminals = new Map<string, LiveTerminal>();
  private readonly root: string;
  private readonly spawn: PtySpawn;
  private readonly shell: string;
  private readonly max: number;

  constructor(options: TerminalOptions) {
    this.root = options.root;
    this.spawn = options.spawn ?? spawnPty;
    this.shell = options.shell?.trim() || defaultShell();
    this.max = options.max ?? MAX_TERMINAL_SESSIONS;
  }

  /** Every session, newest last. An exited shell is still a session. */
  list(): TerminalSession[] {
    return [...this.terminals.values()].map((terminal) => ({ ...terminal.session }));
  }

  get(id: string): TerminalSession | null {
    const terminal = this.terminals.get(id);
    return terminal ? { ...terminal.session } : null;
  }

  has(id: string): boolean {
    return this.terminals.has(id);
  }

  /** Start one interactive shell in the repo root. */
  create(size: { cols?: number; rows?: number } = {}): TerminalSession {
    if (this.terminals.size >= this.max) throw new TerminalLimitError(this.max);

    const cols = asSize(size.cols, DEFAULT_TERMINAL_COLS, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS);
    const rows = asSize(size.rows, DEFAULT_TERMINAL_ROWS, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS);

    const pty = this.spawn({
      shell: this.shell,
      // Interactive, but not a login shell: the person's rc is enough, and a
      // login shell would re-run the whole profile on every session.
      args: ["-i"],
      cwd: this.root,
      env: ptyEnv(),
      cols,
      rows,
    });

    const session: TerminalSession = {
      id: randomBytes(9).toString("base64url"),
      shell: this.shell,
      cwd: this.root,
      label: `${basename(this.shell)} ${basename(this.root)}`,
      cols,
      rows,
      exited: false,
      exitCode: null,
    };

    const live: LiveTerminal = { session, pty, replay: "", listeners: new Set() };

    pty.onData((data) => {
      live.replay = appendReplay(live.replay, data);
      this.emit(live, { type: "data", data });
    });

    pty.onExit(({ exitCode }) => {
      // The row and its output stay: the panel shows "exited" instead of an
      // empty screen, and the person can read what the last command said.
      session.exited = true;
      session.exitCode = exitCode;
      this.emit(live, { type: "exit", exitCode });
    });

    this.terminals.set(session.id, live);
    return { ...session };
  }

  /** Type into the shell exactly as the keyboard would. */
  input(id: string, data: string): void {
    const terminal = this.live(id);
    terminal.pty.write(data);
  }

  /** Tell the shell and its programs the window changed. */
  resize(id: string, cols: number, rows: number): void {
    const terminal = this.live(id);
    if (!Number.isInteger(cols) || !Number.isInteger(rows)) return;
    if (cols < MIN_TERMINAL_COLS || cols > MAX_TERMINAL_COLS) return;
    if (rows < MIN_TERMINAL_ROWS || rows > MAX_TERMINAL_ROWS) return;
    if (terminal.session.cols === cols && terminal.session.rows === rows) return;
    terminal.session.cols = cols;
    terminal.session.rows = rows;
    terminal.pty.resize(cols, rows);
  }

  /** End the shell and forget its row. */
  delete(id: string): boolean {
    const terminal = this.terminals.get(id);
    if (!terminal) return false;
    this.terminals.delete(id);
    terminal.listeners.clear();
    if (!terminal.session.exited) {
      try {
        terminal.pty.kill();
      } catch {
        // The process was already gone; the row is what mattered.
      }
    }
    return true;
  }

  /**
   * Attach a reader: replay what the shell has printed, then stream live bytes
   * and the ending. Returns the unsubscribe, which the SSE route calls when the
   * browser navigates away.
   */
  subscribe(id: string, listener: TerminalListener): () => void {
    const terminal = this.terminals.get(id);
    if (!terminal) throw new NoSuchTerminalError(id);

    if (terminal.replay) listener({ type: "data", data: terminal.replay });
    if (terminal.session.exited) listener({ type: "exit", exitCode: terminal.session.exitCode });

    terminal.listeners.add(listener);
    return () => {
      terminal.listeners.delete(listener);
    };
  }

  /** Kill every shell. Used when tests end and when the server shuts down. */
  dispose(): void {
    for (const id of this.terminals.keys()) this.delete(id);
  }

  private live(id: string): LiveTerminal {
    const terminal = this.terminals.get(id);
    if (!terminal) throw new NoSuchTerminalError(id);
    if (terminal.session.exited) throw new TerminalExitedError(id);
    return terminal;
  }

  private emit(terminal: LiveTerminal, event: TerminalEvent): void {
    for (const listener of terminal.listeners) {
      try {
        listener(event);
      } catch {
        // A broken reader must not take the shell or the other readers down.
      }
    }
  }
}

function asSize(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  return Math.min(Math.max(value, min), max);
}

function appendReplay(replay: string, data: string): string {
  const next = replay + data;
  return next.length > MAX_REPLAY_CHARS ? next.slice(next.length - MAX_REPLAY_CHARS) : next;
}
