import { useCallback, useEffect, useRef, useState } from "react";
import type { ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { ChevronDown, Plus, Terminal as TerminalIcon, TriangleAlert, X } from "lucide-react";

import type { TerminalSession, TerminalList, createApi } from "../lib/api";
import { cn } from "../lib/utils";

import "@xterm/xterm/css/xterm.css";

type Api = ReturnType<typeof createApi>;

/** The row a reload should come back to, when it is still running. */
const ACTIVE_STORAGE_KEY = "zelio.terminal.active";

function rememberedRow(): string | null {
  try {
    return window.sessionStorage.getItem(ACTIVE_STORAGE_KEY);
  } catch {
    // A browser with storage turned off simply starts at the first row.
    return null;
  }
}

function rememberRow(id: string): void {
  try {
    window.sessionStorage.setItem(ACTIVE_STORAGE_KEY, id);
  } catch {
    // Nothing to remember; the reload still lists the sessions.
  }
}

/**
 * The dock at the bottom of the board: real shells, started in the repo root.
 *
 * The page owns no shell state. A session lives on the server, so closing this
 * panel or reloading the tab only drops the reader — reopening lists the same
 * sessions and replays what each one has printed.
 */
export function TerminalPanel({ api, onClose }: { api: Api; onClose: () => void }) {
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  // The xterm data handler outlives a render, so it reads the active row here.
  const activeRef = useRef<string | null>(null);
  activeRef.current = activeId;
  // StrictMode mounts an effect twice. Keep one list/create round-trip so a
  // development reload cannot start two shells in the same empty panel.
  const listingRef = useRef<Promise<Loaded> | null>(null);

  const active = sessions.find((session) => session.id === activeId) ?? null;

  const replaceSession = useCallback((next: TerminalSession) => {
    setSessions((current) => current.map((session) => (session.id === next.id ? next : session)));
  }, []);

  // A reload has to come back to the shells that are still running, and a first
  // visit has to start one. Either way the answer is the server's list.
  useEffect(() => {
    let live = true;
    const request = listingRef.current ?? loadSessions(api);
    listingRef.current = request;
    request
      .then((loaded) => {
        if (!live) return;
        setSessions(loaded.terminals);
        setActiveId(loaded.activeId);
      })
      .catch((cause: unknown) => {
        if (live) setError(cause instanceof Error ? cause.message : "could not open a shell");
      })
      .finally(() => {
        if (listingRef.current === request) listingRef.current = null;
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [api]);

  // One xterm for the whole panel. Switching rows re-feeds it from that
  // session's replay rather than keeping a screen per session: the server
  // already holds the output, and a disposed terminal would lose the scrollback.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const terminal = new Terminal({
      fontFamily: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace',
      fontSize: 12,
      lineHeight: 1.25,
      cursorBlink: true,
      scrollback: 5000,
      theme: readTheme(),
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    terminalRef.current = terminal;
    fitRef.current = fit;

    const fitAndTell = () => {
      try {
        fit.fit();
      } catch {
        // A hidden host has no size yet; the next observation fits it.
      }
      const id = activeRef.current;
      if (id) void api.resizeTerminal(id, terminal.cols, terminal.rows).catch(() => undefined);
    };
    fitAndTell();

    const data = terminal.onData((input) => {
      const id = activeRef.current;
      if (!id) return;
      void api
        .writeTerminal(id, input)
        .catch((cause: unknown) =>
          setError(cause instanceof Error ? cause.message : "could not type into that shell"),
        );
    });

    const observer = new ResizeObserver(fitAndTell);
    observer.observe(host);

    // The board can switch palette while a shell is open; xterm wants the
    // concrete colours, so read them again when the theme attribute changes.
    const themeObserver = new MutationObserver(() => {
      const theme = readTheme();
      if (theme) terminal.options.theme = theme;
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    return () => {
      themeObserver.disconnect();
      observer.disconnect();
      data.dispose();
      terminal.dispose();
      terminalRef.current = null;
      fitRef.current = null;
    };
  }, [api]);

  // Attach to the active row: replay its scrollback, then take live bytes.
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal || !activeId) return;

    terminal.reset();
    rememberRow(activeId);
    const source = api.terminalOutput(activeId);
    const fit = fitRef.current;
    try {
      fit?.fit();
    } catch {
      // The host is still laying out; the next observation fits it.
    }
    void api.resizeTerminal(activeId, terminal.cols, terminal.rows).catch(() => undefined);

    // Bytes that arrive before the first hello are not in its replay. Hold them
    // until the replay is on screen, then append them in order.
    let greeted = false;
    let pending = "";

    const hello = (event: MessageEvent<string>) => {
      try {
        const payload = JSON.parse(event.data) as {
          terminal: TerminalSession | null;
          replay: string;
        };
        // A reconnect replays the whole screen too, so start it clean again.
        if (greeted) terminal.reset();
        greeted = true;
        if (payload.replay) terminal.write(payload.replay);
        if (pending) {
          terminal.write(pending);
          pending = "";
        }
        if (payload.terminal) replaceSession(payload.terminal);
      } catch {
        // A malformed hello only costs the replay.
      }
    };

    const live = (event: MessageEvent<string>) => {
      try {
        const payload = JSON.parse(event.data) as { data?: string };
        if (!payload.data) return;
        if (greeted) terminal.write(payload.data);
        else pending += payload.data;
      } catch {
        // A malformed chunk is skipped; the shell keeps its own state.
      }
    };

    const exit = (event: MessageEvent<string>) => {
      let code: number | null = null;
      try {
        code = (JSON.parse(event.data) as { exitCode?: number | null }).exitCode ?? null;
      } catch {
        // No code to show; the row still says the shell ended.
      }
      setSessions((current) =>
        current.map((session) =>
          session.id === activeId ? { ...session, exited: true, exitCode: code } : session,
        ),
      );
      // Nothing more will arrive on this row; let the next selection attach.
      source.close();
    };

    source.addEventListener("hello", hello as EventListener);
    source.addEventListener("data", live as EventListener);
    source.addEventListener("exit", exit as EventListener);

    terminal.focus();

    return () => {
      source.close();
      terminal.reset();
    };
  }, [api, activeId, replaceSession]);

  const addSession = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createTerminal();
      setSessions(created.terminals);
      setActiveId(created.terminal.id);
      setMenuOpen(false);
    } catch (cause) {
      // A full panel refuses; the running shells are untouched.
      setError(cause instanceof Error ? cause.message : "could not start another shell");
    } finally {
      setBusy(false);
    }
  };

  const closeSession = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    // The neighbour is chosen from the list as it is on screen, not after the
    // row is gone: the person clicked a row, and the next one is next to it.
    const index = sessions.findIndex((session) => session.id === id);
    try {
      const remaining = await api.killTerminal(id);
      setSessions(remaining);
      if (id === activeRef.current) {
        const neighbour = remaining[index] ?? remaining[index - 1] ?? null;
        setActiveId(neighbour?.id ?? null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not close that shell");
    } finally {
      setBusy(false);
    }
  };

  const selectSession = (id: string) => {
    setActiveId(id);
    setMenuOpen(false);
  };

  // Fixed rather than in the page flow: ⌘J has to reach the shell while a
  // ticket drawer (z-50) is open, and the drawer is a full-viewport modal.
  return (
    <section
      aria-label="Terminal"
      className="fixed inset-x-0 bottom-0 z-[65] flex h-[340px] flex-col border-t border-line-strong bg-surface shadow-[0_-18px_45px_-24px_rgb(0_0_0_/_0.35)]"
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-2">
        <span className="rounded-md bg-muted px-2.5 py-1 text-[12.5px] font-medium text-ink">
          Terminal
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-ink-faint" title={active?.cwd}>
          {active ? active.label : loading ? "starting a shell…" : "no sessions"}
        </span>
        {active?.exited ? (
          <span className="rounded-md bg-warning-soft px-2 py-1 text-[11px] text-warning-ink">
            exited{active.exitCode === null ? "" : ` (${active.exitCode})`}
          </span>
        ) : null}
        <button
          type="button"
          onClick={() => void addSession()}
          disabled={busy}
          className="flex size-7 items-center justify-center rounded-md text-ink-soft hover:bg-picked hover:text-ink disabled:opacity-50"
          aria-label="New terminal session"
          title="New session"
        >
          <Plus className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => setMenuOpen((open) => !open)}
          className={cn(
            "flex size-7 items-center justify-center rounded-md text-ink-soft hover:bg-picked hover:text-ink",
            menuOpen && "bg-picked text-ink",
          )}
          aria-label="Terminal sessions"
          aria-expanded={menuOpen}
          title="Sessions"
        >
          <ChevronDown className="size-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-md text-ink-soft hover:bg-picked hover:text-ink"
          aria-label="Close terminal"
          title="Close (⌘J)"
        >
          <X className="size-4" />
        </button>
      </header>

      {error ? (
        <p className="border-b border-warning-line bg-warning-soft px-3 py-1.5 text-[12px] text-warning-ink">
          {error}
        </p>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
        <div ref={hostRef} className="min-w-0 flex-1 px-2 py-1.5" />

        {!loading && sessions.length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-surface text-[12.5px] text-ink-faint">
            <TerminalIcon className="size-5" />
            <p>No shell is running.</p>
            <button
              type="button"
              onClick={() => void addSession()}
              className="rounded-md border border-line-strong px-3 py-1.5 text-[12.5px] font-medium text-ink hover:bg-picked"
            >
              New session
            </button>
          </div>
        ) : null}

        {menuOpen ? (
          <div className="absolute right-2 top-2 z-10 w-64 overflow-hidden rounded-lg border border-line-strong bg-surface py-1 shadow-lg">
            <ul className="max-h-64 overflow-auto">
              {sessions.map((session) => (
                <li key={session.id}>
                  <div
                    className={cn(
                      "group flex items-center gap-2 px-2 py-1.5 text-[12.5px]",
                      session.id === activeId ? "bg-picked text-ink" : "text-ink-soft",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => selectSession(session.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      aria-current={session.id === activeId}
                    >
                      <TerminalIcon className="size-3.5 shrink-0" />
                      <span className="truncate">{session.label}</span>
                      {session.exited ? (
                        <span className="shrink-0 text-[11px] text-warning-ink">exited</span>
                      ) : null}
                    </button>
                    {session.exited ? (
                      <TriangleAlert
                        className="size-3.5 shrink-0 text-warning-ink"
                        aria-label={`exited${session.exitCode === null ? "" : ` (${session.exitCode})`}`}
                      />
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void closeSession(session.id)}
                      disabled={busy}
                      className={cn(
                        "flex size-5 items-center justify-center rounded text-ink-faint hover:bg-muted hover:text-ink focus-visible:opacity-100 disabled:opacity-40",
                        // The active row keeps its kill button visible; the
                        // rest reveal theirs on hover.
                        session.id === activeId
                          ? "opacity-100"
                          : "opacity-0 group-hover:opacity-100",
                      )}
                      aria-label={`Kill ${session.label}`}
                      title="Kill this shell"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

interface Loaded {
  terminals: TerminalSession[];
  activeId: string | null;
}

/** The server's list, or one new shell when the panel is empty. */
async function loadSessions(api: Api): Promise<Loaded> {
  const listed: TerminalList = await api.terminals();
  if (listed.terminals.length > 0) {
    const remembered = rememberedRow();
    const resume =
      listed.terminals.find((session) => session.id === remembered) ?? listed.terminals[0];
    return { terminals: listed.terminals, activeId: resume?.id ?? null };
  }
  const created = await api.createTerminal();
  return { terminals: created.terminals, activeId: created.terminal.id };
}

/**
 * xterm wants concrete colours, and the board's palette is a CSS variable swap.
 * Reading them from the document keeps the terminal inside the panel's theme
 * instead of hard-coding a second palette that drifts.
 */
function readTheme(): ITheme | undefined {
  if (typeof window === "undefined") return undefined;
  const styles = window.getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    background: read("--color-surface", "#ffffff"),
    foreground: read("--color-ink", "#1e1e1e"),
    cursor: read("--color-ink", "#1e1e1e"),
    cursorAccent: read("--color-surface", "#ffffff"),
    selectionBackground: read("--color-picked", "#f1f1f3"),
  };
}
