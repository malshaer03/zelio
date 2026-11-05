import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import {
  BoardError,
  createApi,
  readComment,
  readRunStatus,
  readTurnStatus,
  type AgentRunRecord,
  type BoardEvent,
  type Comment,
  type RunStatus,
  type TurnStatus,
} from "./api";
import { boardReducer, EMPTY_BOARD, MOVE_IN_MS, MOVE_OUT_MS } from "./move-motion";

function mergeComments(current: Comment[] = [], incoming: Comment[]): Comment[] {
  const byId = new Map(current.map((comment) => [comment.id, comment]));
  for (const comment of incoming) byId.set(comment.id, comment);
  return [...byId.values()].toSorted((a, b) => a.created_at.localeCompare(b.created_at));
}

/**
 * The board's only source of truth is the server. Mutations arrive as events,
 * not as optimistic local edits — a card that moves on screen must have moved
 * in the database first.
 */
export function useBoard(token: string) {
  /**
   * Tickets and the moves still playing live together: a column change has to
   * start its shrink in the same commit that changes the ticket, or the card
   * flashes in its new column before it is pulled back.
   */
  const [board, dispatch] = useReducer(boardReducer, EMPTY_BOARD);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [unauthorized, setUnauthorized] = useState(false);
  /**
   * A phone has no shell token. Its Worker session cookie is the credential,
   * and /api/me says whether this tab is a tunnel principal. `null` means the
   * question is still open; `false` on a tokenless local tab means TokenGate.
   */
  const [remote, setRemote] = useState<boolean | null>(null);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  /**
   * What the planner is doing right now. It rides the board's event stream
   * because that stream is already open, authenticated, and closed with the
   * page: a second connection for one line of text would be a second thing to
   * reconnect.
   */
  const [turnStatus, setTurnStatus] = useState<TurnStatus | null>(null);
  /** Live ticket runs, keyed by ticket id. Ephemeral, like the planner status. */
  const [runStatuses, setRunStatuses] = useState<Record<string, RunStatus>>({});
  /** Typed comments, keyed by ticket id. Seeded when a timeline is opened. */
  const [comments, setComments] = useState<Record<string, Comment[]>>({});
  /** The latest stored run per ticket, so the panel can show what it cost. */
  const [runRecords, setRunRecords] = useState<Record<string, AgentRunRecord | null>>({});

  // Memoised: a new client per render would retrigger both effects below on
  // every render, reopening the event stream in a loop.
  const api = useMemo(() => createApi(token), [token]);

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
   * Every card's latest stored run, in one read. Without it a card could only
   * say what its run cost after its timeline had been opened, which is exactly
   * the click the chips exist to save.
   */
  const loadLatestRuns = useCallback(async () => {
    const runs = await api.latestRuns();
    setRunRecords((current) => ({ ...current, ...runs }));
  }, [api]);

  // One session probe. A local tab with a token skips it; a phone without one
  // learns whether its cookie is a tunnel session before any board request.
  useEffect(() => {
    if (token) {
      setRemote(false);
      return;
    }
    let cancelled = false;
    api
      .me()
      .then((me) => {
        if (cancelled) return;
        setCapabilities(me.capabilities);
        if (me.principal.kind === "tunnel") {
          setRemote(true);
          setUnauthorized(false);
        } else {
          setRemote(false);
          setUnauthorized(true);
        }
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setRemote(false);
        if (cause instanceof BoardError && cause.status === 401) setUnauthorized(true);
        else setError(cause instanceof Error ? cause.message : "session unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [api, token]);

  useEffect(() => {
    if (!token && !remote) return;
    let cancelled = false;
    api
      .tickets()
      .then((loaded) => {
        if (cancelled) return;
        dispatch({ type: "loaded", tickets: loaded });
        setUnauthorized(false);
        setConnected(true);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        if (cause instanceof BoardError && cause.status === 401) setUnauthorized(true);
        else setError(cause instanceof Error ? cause.message : "board unavailable");
      });
    // The run read is not part of the board: a card without its run still
    // renders, so a failure here is a missing tooltip, not a broken board.
    loadLatestRuns().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, token, remote, loadLatestRuns]);

  useEffect(() => {
    if (!token) return;
    const source = api.events();

    source.addEventListener("hello", () => setConnected(true));
    source.addEventListener("error", () => setConnected(false));

    const onEvent = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as BoardEvent;
      if (event.type === "ticket_created" || event.type === "ticket_updated") {
        dispatch({ type: "upsert", ticket: event.ticket, animate: !reducedMotion });
        return;
      }
      if (event.type !== "ticket_deleted") return;

      /*
       * A deleted card takes its timeline and its live run with it. Both are
       * keyed by ticket id and can never be reached again, and the drawer
       * closes on its own because it is selected out of the list.
       */
      const ticketId = event.ticket.id;
      dispatch({ type: "forget", ticketId });
      setComments((current) => {
        if (!(ticketId in current)) return current;
        const next = { ...current };
        delete next[ticketId];
        return next;
      });
      setRunStatuses((current) => {
        if (!(ticketId in current)) return current;
        const next = { ...current };
        delete next[ticketId];
        return next;
      });
      setRunRecords((current) => {
        if (!(ticketId in current)) return current;
        const next = { ...current };
        delete next[ticketId];
        return next;
      });
    };

    const onComment = (message: MessageEvent<string>) => {
      const comment = readComment(message);
      if (!comment) return;
      setComments((current) => ({
        ...current,
        [comment.ticket_id]: mergeComments(current[comment.ticket_id], [comment]),
      }));
    };

    source.addEventListener("ticket_created", onEvent as EventListener);
    source.addEventListener("ticket_updated", onEvent as EventListener);
    source.addEventListener("ticket_deleted", onEvent as EventListener);
    source.addEventListener("comment_added", onComment as EventListener);

    const onTurn = (message: MessageEvent<string>) => setTurnStatus(readTurnStatus(message));
    source.addEventListener("turn_status", onTurn as EventListener);

    const onRun = (message: MessageEvent<string>) => {
      const run = readRunStatus(message);
      if (!run) return;
      setRunStatuses((current) => ({ ...current, [run.ticketId]: run }));
      // A finished run is the moment the stored row gains its duration and its
      // tokens. Re-reading them here is what lets the card's chips say what the
      // run cost without a click or a reload.
      if (run.phase !== "running") loadLatestRuns().catch(() => undefined);
    };
    source.addEventListener("run_status", onRun as EventListener);

    return () => source.close();
  }, [api, token, reducedMotion, loadLatestRuns]);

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
    moves: board.moves,
    error,
    connected,
    unauthorized,
    remote: remote === true,
    sessionChecked: remote !== null,
    capabilities,
    turnStatus,
    runStatuses,
    comments,
    runRecords,
    loadComments,
  };
}
