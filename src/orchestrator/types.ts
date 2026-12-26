import type { AgentAction } from "../run/types.js";
import type { ThreadEnvironment, VerifyCheck } from "../db/db.js";
import type { CardSkill, SkillBrief } from "../run/skills.js";
import type { ThinkingLevel } from "../run/thinking.js";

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
  /**
   * Facts the planner read that the developer would otherwise have to
   * rediscover: `path:line — what is true there`, or `reuse — the helper and
   * where it lives`. The card is the whole brief, so this is the only channel
   * the planner's understanding has into the run.
   */
  context?: string[];
  /** Detailed, disposable implementation handoff produced by the planner. */
  plan?: string;
  /** Commands the board runs after the developer's turn to decide the card is done. */
  verify?: VerifyCheck[];
  rationale: string;
  /**
   * How much thinking the developer run should spend on this card. The planner
   * chooses per card: `low` for mechanical work, higher when the card is hard to
   * prove cheaply or sits near concurrency, processes, native code or auth.
   * Absent means the developer profile's own level.
   */
  thinking?: ThinkingLevel;
  /**
   * The model the developer run should use for this card, as the developer
   * harness names it. Absent means the developer profile's own model.
   */
  model?: string;
  /** Explicit developer harness selected by the person for this card. */
  developer_harness?: string;
  /**
   * The skills the developer run reads for this card, chosen by the planner from
   * the enabled ones in `<developer-run>`. The id is stored on the ticket; the
   * name is what the dialog shows.
   */
  skills?: CardSkill[];
  /**
   * Ids of cards in the same draft whose pull requests must be merged before
   * this card's run can start. They become ticket ids when the cards are created.
   */
  depends_on?: string[];
  /** "field: what I assumed" — the things this card makes the person decide. */
  assumed: string[];
  /** "field: what the person chose" — answers, not guesses. Never mixed with `assumed`. */
  decided: string[];
  /**
   * The project repository this card runs in, by name. Absent means the home repository.
   * A card names at most one repository: work in two is two cards.
   */
  board?: string;
}

/** One choice a planning question offers, with what taking it costs. */
export interface PlanningOption {
  /** Stable within the question, minted by the server when the model omits it. */
  id: string;
  /** Imperative and short: "Reuse the existing digests table". */
  label: string;
  /** One line: what it touches and what it costs. An option without one is dropped. */
  cost: string;
  recommended: boolean;
}

/**
 * A decision the planner cannot make for the person. It carries options rather
 * than prose because a question with no options is a form field, and the whole
 * point of the panel is that answering is a click.
 */
export interface PlanningQuestion {
  id: string;
  /** The decision, not the topic. */
  text: string;
  options: PlanningOption[];
  /** True when repo evidence produced the options rather than the model's taste. */
  derived: boolean;
  /** "src/db/db.ts:88 already has digests" — required when `derived`. */
  evidence?: string;
}

/**
 * Which door the person came through, and for the new-task dialog which step.
 * `intake` is the dialog's first, short pass: questions, a card for a small
 * change, or the reading the draft will need. `new-task` drafts the card.
 */
export type PlanMode = "new-task" | "intake" | "chat";

/**
 * One thing the intake wants read before the draft: a question a read-only
 * scout answers with cited paths while the person answers the questions.
 */
export interface ResearchQuestion {
  question: string;
  /** Files or directories to start from; a hint, not a fence. */
  paths: string[];
  /** A linked board whose repository this scout reads instead of this one. */
  board?: string;
}

/** What one scout found, or why it found nothing. */
export interface ResearchFinding {
  question: string;
  /** The scout's cited answer; empty when it failed. */
  answer: string;
  /** Why the scout produced nothing (timeout, spawn failure); null on success. */
  error: string | null;
  durationMs: number;
  /** The linked board whose repository was read; absent for this repository. */
  board?: string;
}

/** One answer from the panel: an option the person clicked, or typed words. */
export interface PlanAnswer {
  questionId: string;
  optionId?: string;
  text?: string;
}

export interface Plan {
  reply: string;
  questions: PlanningQuestion[];
  cards: DraftCard[];
  /** Intake only: what to read before drafting. Absent or empty otherwise. */
  research?: ResearchQuestion[];
  /**
   * Project repos by name. From the intake, the repos it suspects the work also
   * touches; in a stored plan, the repos on this board. The server owns the
   * stored value, never the model.
   */
  boards?: string[];
}

/**
 * The developer run a card will start, as the planner is told about it: which
 * harness it runs on, what that harness can run, and what it runs when a card
 * chooses nothing. The planner picks a card's `model` from `models` only.
 */
export interface DeveloperBrief {
  harness: string;
  /** What the harness printed for `--list-models`; empty when it printed nothing. */
  models: string[];
  /** The developer profile's model; empty is the harness default. */
  model: string;
  /** The developer profile's thinking level. */
  thinking: ThinkingLevel;
  /** The enabled skills a card may choose, without their text. */
  skills?: SkillBrief[];
}

/** A project repository as the planner is told about it. */
export interface LinkedBoardBrief {
  name: string;
  /** Absolute path of its repository. */
  root: string;
  description: string;
}

/**
 * A row in the transcript. Ordinary turns are messages; a note is a record the
 * panel draws as a divider (a handoff between chats) rather than as anyone
 * speaking. Existing rows predate the column and are read as messages.
 */
export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  kind?: "message" | "note";
  /** How long the turn that produced this worked, when the server recorded it. */
  durationMs?: number;
  /** Tool calls the turn made, for the transcript's expandable activity card. */
  actions?: { tool: string; label: string; isError?: boolean }[];
}

/**
 * The context a new conversation inherits from the one it replaced. The summary
 * travels in the prompt because the planner's tools cannot read SQLite, while
 * the id is a reference to the full transcript that still exists locally.
 */
export interface Handoff {
  conversationId: string;
  summary: string;
  messageCount?: number;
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
  /**
   * The bounded trace of tool calls the turn has made, newest last. It travels
   * with the status rather than in a second stream: one event describes one
   * moment of the same process.
   */
  actions?: AgentAction[];
}

/**
 * What the panel renders: the transcript plus the plan it is reviewing. The
 * plan is part of the conversation, not the request, because a reload in the
 * middle of a review must not throw the draft away.
 */
/**
 * Which surface a conversation belongs to. `panel` is the chat with the
 * orchestrator; `task` is one new-task wizard session, which the panel must
 * never show and never write into.
 */
export type ConversationKind = "panel" | "task";

export interface Conversation {
  id: string;
  messages: ChatMessage[];
  plan: Plan | null;
  /** This chat's handoff summary, or the summary it inherited when it began. */
  summary?: string | null;
  /** When set, the conversation id whose summary this chat inherited. */
  summaryFrom?: string | null;
  /** The surface this conversation belongs to. Older rows read as `panel`. */
  kind?: ConversationKind;
  /** Actual planner runtime used for its latest turn, persisted for attribution. */
  plannerHarness?: string | null;
  plannerModel?: string | null;
  /** Chat thread title, auto-set from the first user message; null until then. */
  title?: string | null;
  pinned?: boolean;
  archivedAt?: string | null;
  /** Where this thread's agent runs: the user's checkout, or its own worktree. */
  environment?: ThreadEnvironment;
  /** Project repo (from project_repos) this thread is dedicated to; null/absent is the home folder. */
  repo?: string | null;
}
