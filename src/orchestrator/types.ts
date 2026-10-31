export interface DraftCard {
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
 * What the panel renders: the transcript plus the plan it is reviewing. The
 * plan is part of the conversation, not the request, because a reload in the
 * middle of a review must not throw the draft away.
 */
export interface Conversation {
  id: string;
  messages: ChatMessage[];
  plan: Plan | null;
}
