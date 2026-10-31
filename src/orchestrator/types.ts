export interface DraftCard {
  /**
   * Stable within a conversation, assigned by the server and never by the
   * model's own numbering: it is how a later turn says "card 2 is the one I
   * mean" and how a review sheet knows a card was edited rather than replaced.
   */
  id: string;
  title: string;
  goal: string;
  out_of_scope: string;
  acceptance: string;
  likely_files: string[];
  rationale: string;
  /** "field: what I assumed" — the things this card makes the person decide. */
  assumed: string[];
}

export interface Plan {
  reply: string;
  questions: string[];
  cards: DraftCard[];
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/**
 * What the planner is doing right now, as the harness reports it. The panel
 * prints `label` and picks an icon from `tool`; nothing here is inferred from
 * a phase name, because a phase name is a guess about work we cannot see.
 */
export interface TurnStatus {
  label: string;
  /** The tool in flight, or null while the model is between calls. */
  tool: string | null;
  /**
   * When the turn began, in ms. Stamped once by the server, so a page that
   * loads in the middle of a turn counts from the turn and not from itself.
   */
  startedAt?: number;
}

/**
 * What the panel renders: the transcript plus the plan it is reviewing. The
 * plan is part of the conversation, not the request, because a reload in the
 * middle of a review must not throw the draft away.
 */
export interface Conversation {
  id: string;
  messages: ChatMessage[];
  plan: Plan | null;
}
