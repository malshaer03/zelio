import { useCallback, useEffect, useMemo, useState } from "react";

import {
  BoardError,
  createApi,
  readComment,
  readRunStatus,
  readTurnStatus,
  type BoardEvent,
  type Comment,
  type RunStatus,
  type Ticket,
  type TurnStatus,
} from "./api";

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
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [unauthorized, setUnauthorized] = useState(false);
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

  // Memoised: a new client per render would retrigger both effects below on
  // every render, reopening the event stream in a loop.
  const api = useMemo(() => createApi(token), [token]);

  const loadComments = useCallback(
    async (ticketId: string) => {
      const detail = await api.ticket(ticketId);
      setComments((current) => ({
        ...current,
        [ticketId]: mergeComments(current[ticketId], detail.comments),
      }));
    },
    [api],
  );

  const upsert = useMemo(() => {
    return (ticket: Ticket) => {
      setTickets((current) => {
        const index = current.findIndex((t) => t.id === ticket.id);
        if (index === -1) return [...current, ticket];
        const next = current.slice();
        next[index] = ticket;
        return next;
      });
    };
  }, []);

  /**
   * A deleted card takes its timeline and its live run with it. Both are keyed
   * by ticket id and can never be reached again, and the drawer closes on its
   * own because it is selected out of this list.
   */
  const forget = useMemo(() => {
    return (ticketId: string) => {
      setTickets((current) => current.filter((ticket) => ticket.id !== ticketId));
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
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    api
      .tickets()
      .then((loaded) => {
        if (cancelled) return;
        setTickets(loaded);
        setUnauthorized(false);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        if (cause instanceof BoardError && cause.status === 401) setUnauthorized(true);
        else setError(cause instanceof Error ? cause.message : "board unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [api, token]);

  useEffect(() => {
    if (!token) return;
    const source = api.events();

    source.addEventListener("hello", () => setConnected(true));
    source.addEventListener("error", () => setConnected(false));

    const onEvent = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as BoardEvent;
      if (event.type === "ticket_created" || event.type === "ticket_updated") upsert(event.ticket);
      else if (event.type === "ticket_deleted") forget(event.ticket.id);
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
    };
    source.addEventListener("run_status", onRun as EventListener);

    return () => source.close();
  }, [api, token, upsert, forget]);

  return {
    tickets,
    error,
    connected,
    unauthorized,
    turnStatus,
    runStatuses,
    comments,
    loadComments,
  };
}
