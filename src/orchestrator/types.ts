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
