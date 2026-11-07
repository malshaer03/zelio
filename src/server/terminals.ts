/**
 * The shells behind the docked terminal panel.
 *
 * A session is a real pseudoterminal running an interactive shell, started in
 * the board's repo root. It is never started in a ticket's worktree: the panel
 * is the person's own window on the repo, and a run's checkout is not theirs to
 * type in.
 *
 * The process outlives the page. Closing the panel or reloading the tab only
 * drops the reader, so reopening reattaches to the same shell and replays what
 * it has printed so far. A shell that exits (`exit`, or a crash) keeps its row
 * and its last output instead of vanishing.
 *
 * Only the local principal may reach these routes. A phone has no way to get a
 * shell, and nothing here is in TUNNEL_ROUTES.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";

import type * as NodePty from "node-pty";

import { MAX_TERMINAL_SESSIONS } from "../limits.js";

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

/** The part of node-pty the manager uses, so a test can stand in for it. */
export interface PtyProcess {
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): void;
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

/** The panel asked for one session more than the cap allows. */
export class TerminalLimitError extends Error {
  constructor(readonly max: number) {
    super(`the panel already holds ${max} sessions`);
    this.name = "TerminalLimitError";
  }
}

export interface TerminalOptions {
  /** The board's repo root; every shell starts here. */
  root: string;
  /** Injected in tests so no real shell is spawned. */
  spawn?: PtySpawn;
  /** Defaults to the person's own shell, then `/bin/sh`. */
  shell?: string;
  /** Defaults to MAX_TERMINAL_SESSIONS. */
  max?: number;
}

/** How much output a reattaching reader replays. Older bytes are dropped. */
const MAX_REPLAY_CHARS = 200_000;

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

const MAX_COLS = 500;
const MAX_ROWS = 300;

const require = createRequire(import.meta.url);

/**
 * node-pty is loaded only when a real shell is started. Tests inject a spawn
 * function, so the native module is never loaded there — and the board still
 * builds and type-checks on a machine that has not compiled it yet.
 */
function loadNodePty(): typeof NodePty {
  return require("node-pty") as typeof NodePty;
}

/**
 * npm publishes node-pty's prebuilt spawn helper without the executable bit, so
 * the first `pty.spawn` fails with `posix_spawnp failed` on a clean install.
 * Restore the bit once, before any session starts. A build from source has no
 * helper and a Windows machine has no posix helper at all; both are fine.
 */
function repairSpawnHelper(): void {
  if (process.platform === "win32") return;
  try {
    const root = dirname(dirname(require.resolve("node-pty")));
    const helper = join(root, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
    const mode = statSync(helper).mode;
    if ((mode & 0o111) === 0) chmodSync(helper, mode | 0o755);
  } catch {
    // No prebuilt helper: node-pty built its own, or this platform has none.
  }
}

/** The environment a shell gets: the server's own, with a terminal named. */
function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env;
}

/** What a person's shell is called when nothing says otherwise. */
function defaultShell(): string {
  const configured = process.env.SHELL?.trim();
  if (configured) return configured;
  return process.platform === "win32" ? "powershell.exe" : "/bin/sh";
}

const defaultSpawn: PtySpawn = ({ shell, args, cwd, env, cols, rows }) =>
  loadNodePty().spawn(shell, args, { name: "xterm-256color", cols, rows, cwd, env });

interface LiveTerminal extends TerminalSession {
  process: PtyProcess;
  /** Output chunks, kept for a reattaching reader. */
  chunks: string[];
  chars: number;
  listeners: Set<TerminalListener>;
}

/** A client's size: anything unreadable falls back, anything huge is clamped. */
function clampSize(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

export class TerminalManager {
  private readonly terminals = new Map<string, LiveTerminal>();
  private readonly root: string;
  private readonly spawn: PtySpawn;
  private readonly shell: string;
  readonly max: number;

  constructor(options: TerminalOptions) {
    this.root = resolve(options.root);
    this.spawn = options.spawn ?? defaultSpawn;
    this.shell = options.shell?.trim() || defaultShell();
    this.max = options.max ?? MAX_TERMINAL_SESSIONS;
    repairSpawnHelper();
  }

  /** Every session, oldest first. An exited shell stays here with its output. */
  list(): TerminalSession[] {
    return [...this.terminals.values()].map((terminal) => this.describe(terminal));
  }

  get(id: string): TerminalSession | null {
    const terminal = this.terminals.get(id);
    return terminal ? this.describe(terminal) : null;
  }

  has(id: string): boolean {
    return this.terminals.has(id);
  }

  /**
   * A new shell in the board's repo root. A full panel refuses instead of
   * dropping a session the person may be using. Dead rows are cleared out of
   * the way first, because their output is only worth keeping while it fits.
   */
  create(): TerminalSession {
    const live = [...this.terminals.values()].filter((terminal) => !terminal.exited).length;
    if (live >= this.max) throw new TerminalLimitError(this.max);
    this.pruneExited();

    const id = randomBytes(9).toString("base64url");
    const shell = basename(this.shell);
    const cols = DEFAULT_COLS;
    const rows = DEFAULT_ROWS;

    const child = this.spawn({
      shell: this.shell,
      // `-i` keeps the shell interactive without a login pass: a login shell
      // reads profile files that may chdir, and this shell has one job.
      args: process.platform === "win32" ? [] : ["-i"],
      cwd: this.root,
      env: shellEnv(),
      cols,
      rows,
    });

    const terminal: LiveTerminal = {
      id,
      shell,
      cwd: this.root,
      label: `${shell} ${basename(this.root) || this.root}`,
      cols,
      rows,
      exited: false,
      exitCode: null,
      process: child,
      chunks: [],
      chars: 0,
      listeners: new Set(),
    };

    child.onData((data) => {
      if (terminal.exited) return;
      this.append(terminal, data);
      for (const listener of terminal.listeners) listener({ type: "data", data });
    });
    child.onExit(({ exitCode }) => {
      if (terminal.exited) return;
      terminal.exited = true;
      terminal.exitCode = exitCode;
      for (const listener of terminal.listeners) listener({ type: "exit", exitCode });
      terminal.listeners.clear();
    });

    this.terminals.set(id, terminal);
    return this.describe(terminal);
  }

  /** Type into a shell. A dead shell takes no more input. */
  write(id: string, data: string): boolean {
    const terminal = this.terminals.get(id);
    if (!terminal || terminal.exited) return false;
    terminal.process.write(data);
    return true;
  }

  resize(id: string, cols: unknown, rows: unknown): TerminalSession | null {
    const terminal = this.terminals.get(id);
    if (!terminal) return null;
    if (!terminal.exited) {
      terminal.cols = clampSize(cols, terminal.cols, MAX_COLS);
      terminal.rows = clampSize(rows, terminal.rows, MAX_ROWS);
      terminal.process.resize(terminal.cols, terminal.rows);
    }
    return this.describe(terminal);
  }

  /** Ends the shell and forgets the row. Killing an unknown session is a no-op. */
  kill(id: string): boolean {
    const terminal = this.terminals.get(id);
    if (!terminal) return false;
    this.terminals.delete(id);
    terminal.listeners.clear();
    if (!terminal.exited) {
      terminal.exited = true;
      try {
        terminal.process.kill();
      } catch {
        // The shell was already gone; the row is gone either way.
      }
    }
    return true;
  }

  /**
   * Live output, plus everything printed so far for the reattaching reader.
   * The replay is captured synchronously with the subscription, so bytes
   * printed after this call arrive live exactly once.
   */
  subscribe(
    id: string,
    listener: TerminalListener,
  ): { replay: string; exited: boolean; exitCode: number | null } | null {
    const terminal = this.terminals.get(id);
    if (!terminal) return null;
    const replay = terminal.chunks.join("");
    if (!terminal.exited) terminal.listeners.add(listener);
    return { replay, exited: terminal.exited, exitCode: terminal.exitCode };
  }

  unsubscribe(id: string, listener: TerminalListener): void {
    this.terminals.get(id)?.listeners.delete(listener);
  }

  /** Ends every shell. The process is going away; nothing here should outlive it. */
  closeAll(): void {
    // Deleting the current entry while iterating a Map is safe.
    for (const id of this.terminals.keys()) this.kill(id);
  }

  private describe(terminal: LiveTerminal): TerminalSession {
    return {
      id: terminal.id,
      shell: terminal.shell,
      cwd: terminal.cwd,
      label: terminal.label,
      cols: terminal.cols,
      rows: terminal.rows,
      exited: terminal.exited,
      exitCode: terminal.exitCode,
    };
  }

  /** Keeps the tail of the output, so a replay is bounded but still useful. */
  private append(terminal: LiveTerminal, data: string): void {
    terminal.chunks.push(data);
    terminal.chars += data.length;
    while (terminal.chars > MAX_REPLAY_CHARS && terminal.chunks.length > 1) {
      terminal.chars -= terminal.chunks.shift()?.length ?? 0;
    }
    const first = terminal.chunks[0];
    if (terminal.chars > MAX_REPLAY_CHARS && first !== undefined) {
      const drop = terminal.chars - MAX_REPLAY_CHARS;
      terminal.chunks[0] = first.slice(drop);
      terminal.chars -= drop;
    }
  }

  /** Dead rows are only scrollback; they make room before a new shell starts. */
  private pruneExited(): void {
    if (this.terminals.size < this.max) return;
    for (const [id, terminal] of this.terminals) {
      if (this.terminals.size < this.max) return;
      if (terminal.exited) this.terminals.delete(id);
    }
  }
}
