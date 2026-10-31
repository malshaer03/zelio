import { useCallback, useEffect, useState } from "react";

import { createApi, type BoardEvent, type Ticket } from "./api";

/**
 * The board's only source of truth is the server. Mutations arrive as events,
 * not as optimistic local edits — a card that moves on screen must have moved
 * in the database first.
 */
export function useBoard(token: string) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);

  const api = createApi(token);

  const upsert = useCallback((ticket: Ticket) => {
    setTickets((current) => {
      const index = current.findIndex((t) => t.id === ticket.id);
      if (index === -1) return [...current, ticket];
      const next = current.slice();
      next[index] = ticket;
      return next;
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .tickets()
      .then((loaded) => {
        if (!cancelled) setTickets(loaded);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "board unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  useEffect(() => {
    const source = api.events();

    source.addEventListener("hello", () => setConnected(true));
    source.addEventListener("error", () => setConnected(false));

    const onEvent = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as BoardEvent;
      if (event.type === "ticket_created" || event.type === "ticket_updated") upsert(event.ticket);
    };

    source.addEventListener("ticket_created", onEvent as EventListener);
    source.addEventListener("ticket_updated", onEvent as EventListener);

    return () => source.close();
  }, [api, upsert]);

  return { tickets, error, connected };
}
