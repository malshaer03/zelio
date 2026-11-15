/**
 * The bottom terminal panel: a handful of real shells at the repo root.
 *
 * It is a window on the repo, not on a ticket. A run already has its own
 * worktree and its own trace; this is where a person runs `git`, a test, or a
 * one-off command without leaving the board.
 *
 * Closing the panel hides it. It does not end a session: the server keeps the
 * shell alive, and reopening reattaches and replays what was missed. Only a
 * shell that ends on its own is marked "exited", and it keeps its row and its
 * last screen instead of reconnecting forever.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Plus, SquareTerminal, X } from "lucide-react";

import type { TerminalSession } from "../lib/api";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal as Xterm } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

/** The routes the panel uses, so a test can stand in for the server. */
export interface TerminalApi {
  terminalSessions(): Promise<TerminalSession[]>;
  createTerminalSession(size: { cols: number; rows: number }): Promise<TerminalSession>;
  terminalInput(id: string, data: string): Promise<void>;
  resizeTerminal(id: string, cols: number, rows: number): Promise<void>;
  terminalOutput(id: string): EventSource;
}

export interface TerminalPanelProps {
  /** Toggled by ⌘J. A closed panel keeps its sessions on the server. */
  open: boolean;
  onClose(): void;
  api: TerminalApi;
  /** Injected in tests: a stand-in for the xterm screen. */
  screen?: (session: TerminalSession) => ReactNode;
}

const DEFAULT_SIZE = { cols: 100, rows: 24 };

/**
 * ⌘J opens the panel and ⌘J closes it. A shortcut, not a character, so it works
 * while a field has focus — the same rule ⌘K follows. The listener lives at the
 * board because the panel is unmounted when it is hidden.
 */
export function useTerminalShortcut(toggle: () => void): void {
  const latest = useRef(toggle);
  latest.current = toggle;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "j") return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function TerminalPanel({ open, onClose, api, screen }: TerminalPanelProps) {
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = useCallback(async () => {
    setStarting(true);
    try {
      const session = await api.createTerminalSession(DEFAULT_SIZE);
      setSessions((current) => [...current, session]);
      setActiveId(session.id);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not start a shell");
    } finally {
      setStarting(false);
    }
  }, [api]);

  /**
   * Opening reads the server's list rather than the tab's memory: a reload,
   * or a hidden panel left open in another tab, has to find the same shells.
   * With nothing running it starts one, because an empty terminal panel is a
   * worse answer than a prompt.
   */
  useEffect(() => {
    if (!open) return;
    let live = true;

    void (async () => {
      try {
        const list = await api.terminalSessions();
        if (!live) return;
        setSessions(list);
        if (list.length === 0) {
          await start();
          return;
        }
        setActiveId((current) => {
          if (current && list.some((session) => session.id === current)) return current;
          return (list.find((session) => !session.exited) ?? list[0])?.id ?? null;
        });
        setError(null);
      } catch (cause) {
        if (!live) return;
        setError(cause instanceof Error ? cause.message : "the terminal is unavailable");
      }
    })();

    return () => {
      live = false;
    };
  }, [open, api, start]);

  const exited = useCallback((id: string, exitCode: number | null) => {
    setSessions((current) =>
      current.map((session) =>
        session.id === id ? { ...session, exited: true, exitCode } : session,
      ),
    );
  }, []);

  if (!open) return null;

  const active = sessions.find((session) => session.id === activeId) ?? null;
  const renderScreen =
    screen ??
    ((session: TerminalSession) => (
      <TerminalScreen
        key={session.id}
        session={session}
        api={api}
        onExit={(exitCode) => exited(session.id, exitCode)}
        onError={setError}
      />
    ));

  return (
    <section
      aria-label="Terminal"
      className="terminal-panel flex h-[min(45vh,440px)] shrink-0 flex-col border-t border-line bg-surface"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <SquareTerminal className="size-4 text-ink-faint" aria-hidden="true" />
        <h2 className="text-[12.5px] font-semibold text-ink">Terminal</h2>
        <div className="ml-auto flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Start a session"
            title="Start a session"
            disabled={starting}
            onClick={() => void start()}
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Hide terminal"
            title="Hide terminal (⌘J)"
            onClick={onClose}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="border-b border-danger-line bg-danger-soft px-3 py-1 text-[12px] text-danger-ink"
        >
          {error}
        </p>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 p-2">
          {active ? (
            renderScreen(active)
          ) : (
            <p className="px-2 py-3 text-[12.5px] text-ink-faint">
              No session yet. Press + to start one.
            </p>
          )}
        </div>

        {/*
         * The rail is every session, not just the live ones: a shell that ended
         * says so here, so a dead panel is never mistaken for a slow one.
         */}
        <nav
          aria-label="Sessions"
          className="w-56 shrink-0 overflow-y-auto border-l border-line bg-sunken p-1.5"
        >
          <ul className="flex flex-col gap-0.5">
            {sessions.map((session) => {
              const current = session.id === activeId;
              return (
                <li key={session.id}>
                  <button
                    type="button"
                    aria-current={current ? "true" : undefined}
                    onClick={() => setActiveId(session.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px]",
                      current
                        ? "bg-picked text-ink"
                        : "text-ink-soft hover:bg-muted hover:text-ink",
                      session.exited && "text-ink-faint",
                    )}
                  >
                    <SquareTerminal className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{session.label}</span>
                    {session.exited ? (
                      <span className="ml-auto shrink-0 text-[11px]">
                        exited{session.exitCode === null ? "" : ` ${session.exitCode}`}
                      </span>
                    ) : (
                      <span
                        className="ml-auto size-1.5 shrink-0 rounded-full bg-success-ink"
                        aria-label="running"
                      />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </section>
  );
}

/** The colours xterm cannot read from CSS: it draws on a canvas. */
function palette() {
  if (typeof document === "undefined") {
    return { background: "#ffffff", foreground: "#1e1e1e", cursor: "#6b7280" };
  }
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    background: read("--color-surface", "#ffffff"),
    foreground: read("--color-ink", "#1e1e1e"),
    cursor: read("--color-ink-soft", "#6b7280"),
    selectionBackground: read("--color-picked", "#f1f1f3"),
  };
}

function TerminalScreen({
  session,
  api,
  onExit,
  onError,
}: {
  session: TerminalSession;
  api: TerminalApi;
  onExit(exitCode: number | null): void;
  onError(message: string): void;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const term = useRef<Xterm | null>(null);
  // The ending is reported once, but the callback is a new function on every
  // parent render; the stream must not reconnect just because a row changed.
  const ended = useRef(onExit);
  ended.current = onExit;
  const fit = useRef<FitAddon | null>(null);
  const resizing = useRef<number | undefined>(undefined);

  // The screen: one xterm per session, torn down when the panel hides or the
  // person picks another shell. The server replays the output it missed.
  useEffect(() => {
    const element = host.current;
    if (!element) return;

    const options = palette();
    const screen = new Xterm({
      convertEol: false,
      cursorBlink: true,
      fontSize: 12.5,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
      scrollback: 5_000,
      theme: options,
    });
    const fitAddon = new FitAddon();
    screen.loadAddon(fitAddon);
    screen.open(element);
    try {
      fitAddon.fit();
    } catch {
      // A zero-height panel before layout settles; the observer tries again.
    }
    term.current = screen;
    fit.current = fitAddon;

    const typed = screen.onData((data) => {
      void api.terminalInput(session.id, data).catch((cause: unknown) => {
        onError(cause instanceof Error ? cause.message : "could not send input to the shell");
      });
    });

    // Typing should work as soon as the panel appears, without a click.
    screen.focus();

    const send = () => {
      window.clearTimeout(resizing.current);
      resizing.current = window.setTimeout(() => {
        if (!fit.current || !term.current) return;
        try {
          fit.current.fit();
        } catch {
          return;
        }
        void api
          .resizeTerminal(session.id, term.current.cols, term.current.rows)
          .catch(() => undefined);
      }, 120);
    };

    const observer = new ResizeObserver(send);
    observer.observe(element);

    return () => {
      window.clearTimeout(resizing.current);
      observer.disconnect();
      typed.dispose();
      screen.dispose();
      term.current = null;
      fit.current = null;
    };
  }, [api, session.id]);

  // The output stream. It replays what the shell printed before this mount,
  // then live bytes, then one exit event that ends the reconnect.
  useEffect(() => {
    const source = api.terminalOutput(session.id);
    const handleData = (event: MessageEvent<string>) => {
      try {
        const payload = JSON.parse(event.data) as { type: string; data?: string };
        if (payload.type === "data" && typeof payload.data === "string") {
          term.current?.write(payload.data);
        }
      } catch {
        // A malformed frame is not worth a line in the panel.
      }
    };
    const handleExit = (event: MessageEvent<string>) => {
      let exitCode: number | null = null;
      try {
        const payload = JSON.parse(event.data) as { exitCode?: number | null };
        if (typeof payload.exitCode === "number") exitCode = payload.exitCode;
      } catch {
        // No code is still an exit.
      }
      term.current?.write("\r\n\x1b[2m[the shell exited]\x1b[0m\r\n");
      source.close();
      ended.current(exitCode);
    };

    const handleOpen = () => onError("");
    const handleError = () => onError("Terminal connection lost; reconnecting…");
    source.addEventListener("data", handleData as EventListener);
    source.addEventListener("exit", handleExit as EventListener);
    source.addEventListener("open", handleOpen);
    source.addEventListener("error", handleError);

    return () => {
      source.removeEventListener("data", handleData as EventListener);
      source.removeEventListener("exit", handleExit as EventListener);
      source.removeEventListener("open", handleOpen);
      source.removeEventListener("error", handleError);
      source.close();
    };
  }, [api, onError, session.id]);

  return <div ref={host} className="terminal-screen h-full w-full" data-session={session.id} />;
}
