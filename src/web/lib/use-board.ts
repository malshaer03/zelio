import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import {
  BoardError,
  createApi,
  type AgentRunRecord,
  type CloudAccount,
  type Comment,
  type RunStatus,
  type SpecCandidate,
  type Ticket,
  type TurnStatus,
} from "./api";
import { boardReducer, EMPTY_BOARD, MOVE_IN_MS, MOVE_OUT_MS } from "./move-motion";
import { readCachedSnapshot, snapshotCacheKey, writeCachedSnapshot } from "./snapshot-cache";

function mergeComments(current: Comment[] = [], incoming: Comment[]): Comment[] {
  const byId = new Map(current.map((comment) => [comment.id, comment]));
  for (const comment of incoming) byId.set(comment.id, comment);
  return [...byId.values()].toSorted((a, b) => a.created_at.localeCompare(b.created_at));
}

/** Visible means polls are allowed; hidden tabs cost nothing. */
function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/**
 * The board's only source of truth is the server. A tick says "something
 * changed, ask again"; the snapshot is the answer. There is no second event
 * stream carrying ticket text, so a phone and a local tab share one path.
 */
export function useBoard(token: string) {
  /**
   * Tickets and the moves still playing live together: a column change has to
   * start its shrink in the same commit that changes the ticket, or the card
   * flashes in its new column before it is pulled back.
   */
  const [board, dispatch] = useReducer(boardReducer, EMPTY_BOARD);
  /**
   * Tickets Complete took off the board. They are held apart from `board` on
   * purpose: nothing here is a card, so no column and no move can render one.
   */
  const [archived, setArchived] = useState<Ticket[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  /** The live transport, separate from "the board answered a snapshot". */
  const [live, setLive] = useState(false);
  const [unauthorized, setUnauthorized] = useState(false);
  /** A 401 for a revoked device is not the same dead end as a phone that never paired. */
  const [revoked, setRevoked] = useState(false);
  /**
   * A phone has no shell token. Its Worker session cookie is the credential,
   * and /api/me says whether this tab is a tunnel principal. `null` means the
   * question is still open; `false` on a tokenless local tab means TokenGate.
   */
  const [remote, setRemote] = useState<boolean | null>(null);
  /** The phone's board, from its tunnel session; names its snapshot cache. */
  const [tunnelBoardId, setTunnelBoardId] = useState<string | null>(null);
  /** Which board's slot the snapshot cache reads and writes; null caches nothing. */
  const cacheKey = useRef<string | null>(null);
  const [cacheKeyReady, setCacheKeyReady] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  /** The Zelio Cloud account from /api/account: undefined until read, null when signed out. */
  const [account, setAccount] = useState<CloudAccount | null | undefined>(undefined);
  const [turnStatus, setTurnStatus] = useState<TurnStatus | null>(null);
  /** Live ticket runs, keyed by ticket id. Ephemeral, like the planner status. */
  const [runStatuses, setRunStatuses] = useState<Record<string, RunStatus>>({});
  /** Typed comments, keyed by ticket id. Seeded when a timeline is opened. */
  const [comments, setComments] = useState<Record<string, Comment[]>>({});
  /** The latest stored run per ticket, so the panel can show what it cost. */
  const [runRecords, setRunRecords] = useState<Record<string, AgentRunRecord | null>>({});
  /** Each ticket's spend summed over all of its runs, for the card chip. */
  const [runCosts, setRunCosts] = useState<Record<string, number>>({});
  /** Bumped after every applied snapshot; the panel refetches its open ticket. */
  const [tick, setTick] = useState(0);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  /** The Mac is offline, and when it was last seen. Never a silent stall. */
  const [offline, setOffline] = useState<{ lastSeen: string | null } | null>(null);
  /** The DO's hello build and the Mac's /api/version disagree. */
  const [versionMismatch, setVersionMismatch] = useState(false);

  const api = useMemo(() => createApi(token), [token]);
  const etag = useRef<string | null>(null);
  const rev = useRef(0);
  // One snapshot in flight at a time. A tick that lands while a read is open
  // sets `again`; the caller then does exactly one more read. Without this a
  // slow older answer could overwrite a newer one.
  const loading = useRef(false);
  const again = useRef(false);
  const liveLoaded = useRef(false);
  const loadRef = useRef<(initial: boolean) => Promise<void>>(async () => undefined);

  // Read once: the person's motion preference is not something a running board
  // should keep re-checking. No moves are started at all when it is set, so
  // cards simply appear in their new column.
  const reducedMotion = useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true,
    [],
  );

  const loadComments = useCallback(
    async (ticketId: string) => {
      const detail = await api.ticket(ticketId);
      setComments((current) => ({
        ...current,
        [ticketId]: mergeComments(current[ticketId], detail.comments),
      }));
      setRunRecords((current) => ({ ...current, [ticketId]: detail.run }));
    },
    [api],
  );

  /**
   * One snapshot read. The first call has no ETag; every tick sends the one we
   * last saw, so an unchanged board costs a 304 and no payload.
   */
  const loadSnapshot = useCallback(
    async (initial: boolean) => {
      if (loading.current) {
        again.current = true;
        return;
      }
      loading.current = true;
      try {
        const result = await api.snapshot(initial ? undefined : (etag.current ?? undefined));
        if (result.status === 304) {
          setConnected(true);
          setOffline(null);
          return;
        }

        const snapshot = result.snapshot;
        if (!snapshot) return;

        etag.current = result.etag;
        rev.current = snapshot.rev;
        dispatch({
          type: initial ? "loaded" : "sync",
          tickets: snapshot.tickets,
          animate: !reducedMotion,
        });
        setArchived(snapshot.archived ?? []);
        setRunRecords(snapshot.runs ?? {});
        setRunCosts(snapshot.costs ?? {});
        setTurnStatus(snapshot.turnStatus ?? null);
        setRunStatuses(
          Object.fromEntries((snapshot.runStatuses ?? []).map((run) => [run.ticketId, run])),
        );
        setLastUpdated(snapshot.serverTime);
        liveLoaded.current = true;
        if (cacheKey.current) {
          void writeCachedSnapshot(cacheKey.current, snapshot, snapshot.serverTime);
        }
        setConnected(true);
        setOffline(null);
        setUnauthorized(false);
        setError(null);
        setTick((current) => current + 1);
      } catch (cause: unknown) {
        if (cause instanceof BoardError) {
          if (cause.status === 401) {
            setUnauthorized(true);
            setRevoked(cause.code === "session_revoked");
            return;
          }
          if (cause.status === 503 && cause.code === "mac_offline") {
            setConnected(false);
            setOffline({ lastSeen: cause.lastSeen });
            return;
          }
        }
        setConnected(false);
        setError(cause instanceof Error ? cause.message : "board unavailable");
      } finally {
        loading.current = false;
        if (again.current) {
          again.current = false;
          void loadRef.current(false);
        }
      }
    },
    [api, reducedMotion],
  );

  loadRef.current = loadSnapshot;

  // One session probe, for both kinds of tab. A phone learns whether its
  // cookie is a tunnel session before any board request; a local tab learns
  // the capabilities it may render from. The token path cannot skip the
  // question: the terminal panel is one of those capabilities, and a local
  // tab always holds a token.
  useEffect(() => {
    let cancelled = false;
    if (token) setRemote(false);
    api
      .me()
      .then((me) => {
        if (cancelled) return;
        setCapabilities(me.capabilities);
        if (me.principal.kind === "tunnel") {
          setTunnelBoardId(me.principal.boardId ?? null);
          setRemote(true);
          setUnauthorized(false);
          setRevoked(false);
        } else if (!token) {
          // A tokenless tab has not passed the TokenGate; a local tab with a
          // token already has.
          setRemote(false);
          setUnauthorized(true);
        }
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        // A local tab's board reads already report a dead server.
        if (token) return;
        setRemote(false);
        if (cause instanceof BoardError && cause.status === 401) {
          setUnauthorized(true);
          setRevoked(cause.code === "session_revoked");
        } else {
          setError(cause instanceof Error ? cause.message : "session unavailable");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, token]);

  // The signed-in account, for the local board only: a phone is never told it.
  // Read again whenever the tab comes back, so a `zelio login` as someone else
  // or a `zelio logout` in a terminal shows without reloading the board.
  useEffect(() => {
    if (remote === null) return;
    if (remote === true) {
      setAccount(null);
      return;
    }
    let cancelled = false;
    const read = () => {
      void api.account().then((next) => {
        if (!cancelled) setAccount(next);
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [api, remote]);

  // The cache slot belongs to one board: a local tab's token is per folder, a
  // phone's tunnel session names its board. Until one is known nothing is read
  // or written, so a second board never paints the first one's tickets.
  useEffect(() => {
    let cancelled = false;
    cacheKey.current = null;
    setCacheKeyReady(null);
    void snapshotCacheKey({ token, boardId: remote ? tunnelBoardId : null }).then((key) => {
      if (cancelled) return;
      cacheKey.current = key;
      setCacheKeyReady(key);
    });
    return () => {
      cancelled = true;
    };
  }, [token, remote, tunnelBoardId]);

  // Paint the last snapshot immediately, then let the live read replace it.
  // A phone that opens in a tunnel should not stare at an empty board.
  useEffect(() => {
    if (!cacheKeyReady) return;
    let cancelled = false;
    void (async () => {
      const cached = await readCachedSnapshot(cacheKeyReady);
      if (cancelled || !cached || liveLoaded.current) return;
      dispatch({ type: "loaded", tickets: cached.snapshot.tickets });
      setArchived(cached.snapshot.archived ?? []);
      setRunRecords(cached.snapshot.runs ?? {});
      setTurnStatus(cached.snapshot.turnStatus ?? null);
      setRunStatuses(
        Object.fromEntries((cached.snapshot.runStatuses ?? []).map((run) => [run.ticketId, run])),
      );
      setLastUpdated(cached.savedAt);
    })();
    return () => {
      cancelled = true;
    };
  }, [cacheKeyReady]);

  useEffect(() => {
    if (!token && !remote) return;
    void loadSnapshot(true);
  }, [api, token, remote, loadSnapshot]);

  // Version skew is only visible across the tunnel: /api/rev carries the build
  // from the Mac's hello, while /api/version is answered by the live Mac.
  useEffect(() => {
    if (!remote) {
      setVersionMismatch(false);
      return;
    }
    let cancelled = false;
    Promise.all([api.version(), api.rev()])
      .then(([version, boardRev]) => {
        if (cancelled) return;
        setVersionMismatch(
          Boolean(boardRev.build && version.build && boardRev.build !== version.build),
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, remote]);

  /**
   * The fast path. A local tab uses a content-free SSE tick; a phone uses the
   * hibernating WebSocket. Both only say "revision changed".
   */
  useEffect(() => {
    if (!token && !remote) return;

    if (token) {
      const source = api.ticks();
      const onTick = () => {
        setLive(true);
        void loadSnapshot(false);
      };
      source.addEventListener("hello", onTick);
      source.addEventListener("tick", onTick);
      source.addEventListener("error", () => setLive(false));
      return () => source.close();
    }

    let closed = false;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      socket = api.live();
      socket.addEventListener("open", () => {
        attempt = 0;
        setLive(true);
      });
      socket.addEventListener("message", (event) => {
        setLive(true);
        try {
          const frame = JSON.parse(String(event.data)) as { t?: unknown };
          if (frame.t === "hello" || frame.t === "rev") void loadSnapshot(false);
        } catch {
          // A frame we cannot read is not a reason to tear down the socket.
        }
      });
      socket.addEventListener("close", () => {
        if (closed) return;
        setLive(false);
        // Backoff with jitter: a phone on a flaky network should not hammer
        // the DO, and a dropped socket must be visible, never silent.
        const ceiling = Math.min(30_000, 1_000 * 2 ** attempt);
        attempt += 1;
        timer = setTimeout(connect, ceiling * (0.5 + Math.random() / 2));
      });
      socket.addEventListener("error", () => setLive(false));
    };

    connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      socket?.close();
    };
  }, [api, token, remote, loadSnapshot]);

  /**
   * The fallback. A DO-answered revision poll every 30s while visible, backing
   * off to 60s after five quiet minutes. Visibility also forces a refetch,
   * because a phone that just came back is exactly the stale one.
   */
  useEffect(() => {
    if (!token && !remote) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastChange = Date.now();

    const schedule = (delay: number) => {
      if (stopped) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void poll(), delay);
    };

    const poll = async () => {
      if (stopped) return;
      if (!visible()) return;
      try {
        const current = await api.rev();
        if (current.rev !== rev.current) {
          lastChange = Date.now();
          void loadSnapshot(false);
        }
        schedule(Date.now() - lastChange > 5 * 60_000 ? 60_000 : 30_000);
      } catch (cause) {
        if (cause instanceof BoardError && cause.status === 401) {
          setUnauthorized(true);
          setRevoked(cause.code === "session_revoked");
          return;
        }
        schedule(30_000);
      }
    };

    const onVisibility = () => {
      if (!visible()) return;
      lastChange = Date.now();
      void loadSnapshot(false);
      schedule(30_000);
    };

    schedule(30_000);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [api, token, remote, loadSnapshot]);

  /**
   * A comment appears immediately and disappears if the Mac refuses it. The
   * composer keeps the text on failure, so a rollback is visible without
   * making the person retype what they said.
   */
  const addComment = useCallback(
    async (ticketId: string, text: string): Promise<Comment> => {
      const optimistic: Comment = {
        id: `optimistic-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        ticket_id: ticketId,
        type: "comment",
        text,
        author: "user",
        blocker_kind: null,
        created_at: new Date().toISOString(),
      };
      setComments((current) => ({
        ...current,
        [ticketId]: mergeComments(current[ticketId], [optimistic]),
      }));

      try {
        const saved = await api.comment(ticketId, text);
        setComments((current) => ({
          ...current,
          [ticketId]: mergeComments(
            (current[ticketId] ?? []).filter((comment) => comment.id !== optimistic.id),
            [saved],
          ),
        }));
        return saved;
      } catch (cause) {
        setComments((current) => ({
          ...current,
          [ticketId]: (current[ticketId] ?? []).filter((comment) => comment.id !== optimistic.id),
        }));
        throw cause;
      }
    },
    [api],
  );

  /**
   * A new card appears where the person just confirmed it. The real ticket
   * replaces it as soon as the Mac answers; a failure removes the ghost.
   */
  const createTicket = useCallback(
    async (
      card: SpecCandidate & { title: string; depends_on?: string[] },
      attachments: string[] = [],
      options: { quick?: boolean; conversationId?: string; plannerHarness?: string } = {},
    ): Promise<Ticket> => {
      const now = new Date().toISOString();
      const optimistic: Ticket = {
        id: `optimistic-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        title: card.title,
        goal: card.goal,
        out_of_scope: card.out_of_scope,
        acceptance: card.acceptance,
        likely_files: card.likely_files,
        context: card.context ?? [],
        depends_on: card.depends_on ?? [],
        plan: card.plan ?? null,
        verify: card.verify ?? [],
        attachments,
        state: "proposed",
        profile: null,
        planner_harness: options.plannerHarness ?? null,
        blocker_kind: null,
        blocker_reason: null,
        blocker_unblock: null,
        quick: options.quick === true,
        prepare_error: null,
        created_at: now,
        updated_at: now,
        confirmed_at: null,
      };
      dispatch({ type: "upsert", ticket: optimistic, animate: false });

      try {
        const saved = await api.createTicket(card, attachments, options);
        dispatch({ type: "forget", ticketId: optimistic.id });
        dispatch({ type: "upsert", ticket: saved, animate: false });
        return saved;
      } catch (cause) {
        dispatch({ type: "forget", ticketId: optimistic.id });
        throw cause;
      }
    },
    [api],
  );

  /**
   * Shrinking and growing are separate CSS animations, so a timer hands the
   * card from the first to the second and then stops rendering the ghost. The
   * key is id *and* phase: retargeting a move reuses the id but must restart
   * the clock. The inline animation durations use the same constants, so the
   * DOM never outlives (or cuts short) what is on screen.
   */
  const timers = useRef(new Map<string, number>());

  useEffect(() => {
    const wanted = new Set(board.moves.map((move) => `${move.id}:${move.phase}`));
    for (const [key, timer] of timers.current) {
      if (wanted.has(key)) continue;
      window.clearTimeout(timer);
      timers.current.delete(key);
    }

    for (const move of board.moves) {
      const key = `${move.id}:${move.phase}`;
      if (timers.current.has(key)) continue;
      const duration = move.phase === "out" ? MOVE_OUT_MS : MOVE_IN_MS;
      timers.current.set(
        key,
        window.setTimeout(() => {
          timers.current.delete(key);
          dispatch({
            type: move.phase === "out" ? "out-finished" : "in-finished",
            id: move.id,
          });
        }, duration),
      );
    }
  }, [board.moves]);

  // Clearing on unmount only, so a new move never restarts a running timer.
  useEffect(() => {
    const scheduled = timers.current;
    return () => {
      for (const timer of scheduled.values()) window.clearTimeout(timer);
      scheduled.clear();
    };
  }, []);

  return {
    tickets: board.tickets,
    archived,
    moves: board.moves,
    error,
    connected,
    live,
    unauthorized,
    revoked,
    remote: remote === true,
    sessionChecked: remote !== null,
    capabilities,
    account,
    versionMismatch,
    turnStatus,
    runStatuses,
    comments,
    runRecords,
    runCosts,
    loadComments,
    addComment,
    createTicket,
    tick,
    lastUpdated,
    offline,
  };
}
