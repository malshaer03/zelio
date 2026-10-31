import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

import {
  canTransition,
  checkSpec,
  describeRefusal,
  TransitionError,
  type SpecFields,
  type State,
} from "./lifecycle.js";

export interface Ticket extends SpecFields {
  id: string;
  title: string;
  state: State;
  profile: string | null;
  blocker_kind: "decision" | "needs_human" | null;
  blocker_reason: string | null;
  blocker_unblock: string | null;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
}

export interface Comment {
  id: string;
  ticket_id: string;
  type: "decision" | "blocker" | "done" | "system";
  text: string;
  author: string;
  created_at: string;
}

export type BoardEvent =
  | { type: "ticket_created"; ticket: Ticket }
  | { type: "ticket_updated"; ticket: Ticket }
  | { type: "comment_added"; comment: Comment };

const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE IF NOT EXISTS tickets (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    goal          TEXT NOT NULL DEFAULT '',
    out_of_scope  TEXT NOT NULL DEFAULT '',
    acceptance    TEXT NOT NULL DEFAULT '',
    likely_files  TEXT NOT NULL DEFAULT '[]',
    state         TEXT NOT NULL,
    profile       TEXT,
    blocker_kind  TEXT,
    blocker_reason TEXT,
    blocker_unblock TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    confirmed_at  TEXT
  );

  CREATE TABLE IF NOT EXISTS comments (
    id         TEXT PRIMARY KEY,
    ticket_id  TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    type       TEXT NOT NULL,
    text       TEXT NOT NULL,
    author     TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_tickets_state ON tickets(state);
  CREATE INDEX IF NOT EXISTS idx_comments_ticket ON comments(ticket_id, created_at);
  `,
];

type Row = Record<string, unknown>;

function toTicket(row: Row): Ticket {
  return {
    id: String(row.id),
    title: String(row.title),
    goal: String(row.goal),
    out_of_scope: String(row.out_of_scope),
    acceptance: String(row.acceptance),
    likely_files: JSON.parse(String(row.likely_files)) as string[],
    state: String(row.state) as State,
    profile: row.profile === null ? null : String(row.profile),
    blocker_kind: (row.blocker_kind ?? null) as Ticket["blocker_kind"],
    blocker_reason: row.blocker_reason === null ? null : String(row.blocker_reason),
    blocker_unblock: row.blocker_unblock === null ? null : String(row.blocker_unblock),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    confirmed_at: row.confirmed_at === null ? null : String(row.confirmed_at),
  };
}

export interface NewTicket {
  title: string;
  goal?: string;
  out_of_scope?: string;
  acceptance?: string;
  likely_files?: string[];
  state?: State;
  profile?: string | null;
}

/**
 * Thin persistence layer. It owns the schema and the state machine; it does not
 * know about HTTP, React, or agents.
 */
export class ZelioDb {
  private readonly db: DatabaseSync;
  private readonly listeners = new Set<(event: BoardEvent) => void>();

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON");
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL");
    for (const migration of MIGRATIONS) this.db.exec(migration);
  }

  close(): void {
    this.db.close();
  }

  /** The board subscribes to this; the server fans it out over SSE. */
  onChange(listener: (event: BoardEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: BoardEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  listTickets(): Ticket[] {
    const rows = this.db
      .prepare("SELECT * FROM tickets ORDER BY created_at ASC, id ASC")
      .all() as Row[];
    return rows.map(toTicket);
  }

  getTicket(id: string): Ticket | null {
    const row = this.db.prepare("SELECT * FROM tickets WHERE id = ?").get(id) as Row | undefined;
    return row ? toTicket(row) : null;
  }

  createTicket(input: NewTicket): Ticket {
    const now = new Date().toISOString();
    const state = input.state ?? "proposed";
    const ticket: Ticket = {
      id: `T-${randomUUID().slice(0, 8)}`,
      title: input.title,
      goal: input.goal ?? "",
      out_of_scope: input.out_of_scope ?? "",
      acceptance: input.acceptance ?? "",
      likely_files: input.likely_files ?? [],
      state,
      profile: input.profile ?? null,
      blocker_kind: null,
      blocker_reason: null,
      blocker_unblock: null,
      created_at: now,
      updated_at: now,
      confirmed_at: state === "todo" ? now : null,
    };

    this.db
      .prepare(
        `INSERT INTO tickets (id, title, goal, out_of_scope, acceptance, likely_files, state,
           profile, blocker_kind, blocker_reason, blocker_unblock, created_at, updated_at, confirmed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ticket.id,
        ticket.title,
        ticket.goal,
        ticket.out_of_scope,
        ticket.acceptance,
        JSON.stringify(ticket.likely_files),
        ticket.state,
        ticket.profile,
        null,
        null,
        null,
        ticket.created_at,
        ticket.updated_at,
        ticket.confirmed_at,
      );

    this.emit({ type: "ticket_created", ticket });
    return ticket;
  }

  /**
   * Confirm a proposed card. The spec gate is enforced here so no path — API,
   * CLI, or agent — can put an unchecked ticket on the board.
   */
  confirmTicket(id: string): Ticket {
    const ticket = this.getTicket(id);
    if (!ticket) throw new TransitionError("proposed", "todo", `no ticket ${id}`);
    if (!canTransition(ticket.state, "todo")) {
      throw new TransitionError(ticket.state, "todo", describeRefusal(ticket.state, "todo"));
    }
    const spec = checkSpec(ticket);
    if (!spec.ok) {
      throw new TransitionError(
        ticket.state,
        "todo",
        `spec is incomplete: ${spec.missing.join(", ")}`,
      );
    }
    return this.setState(id, "todo", { confirmed_at: new Date().toISOString() });
  }

  transition(id: string, to: State, extra: Partial<Ticket> = {}): Ticket {
    const ticket = this.getTicket(id);
    if (!ticket) throw new TransitionError("todo", to, `no ticket ${id}`);
    return this.setState(id, to, extra);
  }

  private setState(id: string, to: State, extra: Partial<Ticket>): Ticket {
    const ticket = this.getTicket(id);
    if (!ticket) throw new TransitionError("proposed", to, `no ticket ${id}`);
    if (!canTransition(ticket.state, to)) {
      throw new TransitionError(ticket.state, to, describeRefusal(ticket.state, to));
    }

    const now = new Date().toISOString();
    const next: Ticket = { ...ticket, ...extra, state: to, updated_at: now };

    this.db
      .prepare(
        `UPDATE tickets SET state = ?, profile = ?, blocker_kind = ?, blocker_reason = ?,
           blocker_unblock = ?, updated_at = ?, confirmed_at = ? WHERE id = ?`,
      )
      .run(
        next.state,
        next.profile,
        next.blocker_kind,
        next.blocker_reason,
        next.blocker_unblock,
        next.updated_at,
        next.confirmed_at,
        id,
      );

    this.emit({ type: "ticket_updated", ticket: next });
    return next;
  }

  addComment(input: {
    ticket_id: string;
    type: Comment["type"];
    text: string;
    author?: string;
  }): Comment {
    const comment: Comment = {
      id: randomUUID(),
      ticket_id: input.ticket_id,
      type: input.type,
      text: input.text,
      author: input.author ?? "orchestrator",
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        "INSERT INTO comments (id, ticket_id, type, text, author, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        comment.id,
        comment.ticket_id,
        comment.type,
        comment.text,
        comment.author,
        comment.created_at,
      );
    this.emit({ type: "comment_added", comment });
    return comment;
  }

  listComments(ticketId: string): Comment[] {
    const rows = this.db
      .prepare("SELECT * FROM comments WHERE ticket_id = ? ORDER BY created_at ASC")
      .all(ticketId) as unknown as Comment[];
    return rows;
  }
}
