import { spawn } from "node:child_process";

import { absoluteAttachments, type AttachmentImage } from "../attachments.js";
import { actionDetail, finishAction, startAction, toolResultText } from "../run/actions.js";
import {
  resolveThinkingLevel,
  parseThinkingLevel,
  thinkingArgs,
  type ThinkingLevel,
} from "../run/thinking.js";
import type { AgentAction } from "../run/types.js";
import { renderWorkflowBrief, type StageWorkflow } from "../run/workflow.js";
import { NEW_TASK_PROMPT } from "./new-task-prompt.js";
import {
  MAX_CARD_CHECKS,
  MAX_CARD_CONTEXT,
  MAX_CONTEXT_CHARS,
  acceptanceChecks,
} from "./contract.js";
import { ORCHESTRATOR_PROMPT, SUMMARY_PROMPT } from "./prompt.js";
import type {
  ChatMessage,
  DraftCard,
  Handoff,
  Plan,
  PlanningOption,
  PlanningQuestion,
  PlanMode,
  TurnStatus,
} from "./types.js";

/**
 * Runs the orchestrator as a subprocess and returns its plan.
 *
 * Everything here is deliberately boring: one turn, one JSON block, a hard
 * timeout, and a read-only toolset. The agent that plans must never be able to
 * write to the repo — the whole design rests on planning and doing being
 * different agents.
 */

export class OrchestratorError extends Error {
  kind: "harness" | "timeout" | "output";

  constructor(kind: "harness" | "timeout" | "output", message: string) {
    super(message);
    this.name = "OrchestratorError";
    this.kind = kind;
  }
}

/** What the planner is allowed to know about the board: enough to not repeat it. */
export interface BoardTicket {
  id: string;
  title: string;
  state: string;
}

/**
 * What one planner turn actually cost, as observed.
 *
 * Only things the process reported: when it first spoke, how long it ran, which
 * tools it ran, how much text went in and came out. Tokens are deliberately
 * absent — the RPC does not report them, and a made-up token count is a metric
 * that cannot be trusted later.
 */
export interface TurnStats {
  /** Spawn → the first record the harness wrote. The "it is alive" number. */
  firstEventMs: number | null;
  /** Spawn → exit. The model's time, not the board's. */
  harnessMs: number;
  toolCalls: number;
  /** Tools that reported `isError`. A failed grep is a round the planner paid for. */
  toolErrors: number;
  promptChars: number;
  outputChars: number;
  /** The ceiling this turn ran under. Zero means it had none. */
  toolBudget: number;
  /** How the budget ended the turn, or null when it did not have to. */
  capped: BudgetStop | null;
}

/**
 * `steer` is the model being told to write the block; `hard` is the process
 * being stopped because it kept calling tools anyway. The first is the budget
 * working; the second is the budget failing safely.
 */
export type BudgetStop = "steer" | "hard";

/** Nothing ran: a turn served by an injected planner in a test. */
export const EMPTY_TURN_STATS: TurnStats = {
  firstEventMs: null,
  harnessMs: 0,
  toolCalls: 0,
  toolErrors: 0,
  promptChars: 0,
  outputChars: 0,
  toolBudget: 0,
  capped: null,
};

export interface RunOptions {
  repoRoot: string;
  messages: ChatMessage[];
  /** The cached repo map, prepended to the prompt. Empty falls back to reading. */
  brief?: string;
  /**
   * The draft on the table. Without it the model re-derives every card from
   * prose each turn, so numbers and constraints drift between turns.
   */
  plan?: Plan | null;
  /**
   * Tickets that already exist. A card the person accepted is a ticket, and
   * without this list the planner re-proposes it: the transcript says the
   * cards were accepted, not what they became.
   */
  board?: BoardTicket[];
  /** The summary carried over from a conversation that reached its limit. */
  handoff?: Handoff | null;
  /**
   * Screenshots the person attached, relative to the repo root. The planner sees
   * the images directly and the paths in its prompt, so a later turn — and the
   * run it writes — can find the same files again.
   */
  attachments?: string[];
  /** The images themselves, read from those paths by the caller. */
  images?: AttachmentImage[];
  /** The door the person came through, when it changes what this turn is for. */
  mode?: PlanMode;
  /** Defaults to ZELIO_HARNESS or `pi`. */
  command?: string;
  timeoutMs?: number;
  /** The planner's thinking level. Defaults to high; the spec is the product. */
  thinking?: ThinkingLevel;
  /**
   * How many tool calls this turn may make before it has to write the block.
   * Defaults to ZELIO_PLANNER_BUDGET or `DEFAULT_TOOL_BUDGET`; zero is no
   * budget. The wall clock is rounds × the model, so this is the only lever
   * that bounds the turn without changing the model.
   */
  budget?: number;
  /**
   * The standing instructions the developer run will inherit. Drafting against
   * them is what keeps a card's acceptance criteria from asking for a check the
   * run is configured to skip.
   */
  workflow?: StageWorkflow | null;
  /**
   * Called as the harness reports what the planner is doing. The panel prints
   * these lines, so they come from tool events and never from a phase name.
   */
  onStatus?: (status: TurnStatus) => void;
  /** Everything the turn cost, reported once when the harness exits. */
  onStats?: (stats: TurnStats) => void;
}

export interface SummaryOptions {
  repoRoot: string;
  messages: ChatMessage[];
  plan?: Plan | null;
  board?: BoardTicket[];
  /** A summary this conversation inherited, so a second handoff does not lose it. */
  priorSummary?: string | null;
  command?: string;
  timeoutMs?: number;
  /** Defaults to high for the same reason the planner does. */
  thinking?: ThinkingLevel;
  onStatus?: (status: TurnStatus) => void;
  /** Everything the turn cost, reported once when the harness exits. */
  onStats?: (stats: TurnStats) => void;
}

/** A summary is allowed to take a while, but never as long as a planning turn. */
export const SUMMARY_TIMEOUT_MS = 30_000;

// Read-only tools only. `bash`, `edit` and `write` are absent on purpose: a
// planner that can run commands is a planner that can "just fix it". The web
// and explore tools come from `web.ts`, shipped as a pi extension: looking
// something up is a read, the repo scout is a read one level down, and pi has
// neither of its own.
const TOOLS = "read,grep,find,ls,web_search,web_fetch,explore";

/** The compiled extension beside this file; a source run (tests) has no dist. */
const EXTENSION = new URL("./web.js", import.meta.url);
export const MAX_CARDS = 7;

/**
 * How many tool calls a panel turn gets.
 *
 * Ten, because the measured number was 17 and 32 at 2-3s per round, and nothing
 * in the turn told the planner it was spending anything. Six or seven reads plus
 * a couple of searches is what a card actually cites; the rest was the planner
 * looking around. Short enough that the turn has a ceiling instead of a timeout.
 */
export const DEFAULT_TOOL_BUDGET = 10;

/**
 * The new-task door gets more room.
 *
 * A chat can read a little, ask, and read again next turn. The wizard has one
 * description and one turn, so every file that matters has to be read now:
 * three to five reads plus the tests is not looking around, it is the minimum
 * evidence a checkable card needs.
 */
export const DEFAULT_NEW_TASK_TOOL_BUDGET = 30;

/** Extra tool calls a stopped turn may make before the process is killed. */
const BUDGET_OVERTUN = 3;

/**
 * A configured budget wins; a bad value is a startup error rather than a silent
 * fallback, because a typo would otherwise leave the planner unbounded. Zero is
 * not a typo: it turns the budget off.
 */
export function resolveToolBudget(
  value: string | undefined,
  source: string,
  fallback: number,
): number {
  if (!value?.trim()) return fallback;
  const budget = Number(value.trim());
  if (!Number.isInteger(budget) || budget < 0) {
    throw new Error(
      `${source} must be a whole number of tool calls (0 turns it off), got "${value}"`,
    );
  }
  return budget;
}

/**
 * The door decides the ceiling.
 *
 * An explicit budget (a CLI flag, or a test) wins for both doors. Otherwise each
 * door reads its own env var and falls back to its own default, so raising the
 * wizard's room does not also raise the chat's.
 */
export function resolvePlannerBudget(mode: PlanMode | undefined, configured?: number): number {
  if (configured !== undefined) return configured;
  const newTask = mode === "new-task";
  return resolveToolBudget(
    newTask ? process.env.ZELIO_NEW_TASK_BUDGET : process.env.ZELIO_PLANNER_BUDGET,
    newTask ? "ZELIO_NEW_TASK_BUDGET" : "ZELIO_PLANNER_BUDGET",
    newTask ? DEFAULT_NEW_TASK_TOOL_BUDGET : DEFAULT_TOOL_BUDGET,
  );
}

/**
 * The budget, said in the prompt as well as enforced in the loop.
 *
 * A limit the model cannot see is a trap: it spends its last round opening a
 * file it does not need and then has no turn left to write the card. The number
 * up front is what makes it spend the first rounds on evidence instead.
 */
export function renderBudget(budget: number): string {
  if (budget <= 0) return "";
  return `<budget tool-calls="${budget}">
You have ${budget} tool calls this turn. Spend them on what a card will have to cite — the file it names, the route, the table — not on a tour: the index above already carries the file list, the scripts and the README.

A ceiling is not a target. A change confined to one file and its test needs two or three reads; a store, a route and a screen needs the path traced end to end. Stop when the next file would not change a field of the card.

At ${budget} the turn stops. Write the block from what you have read, and put every file you did not open in \`assumed\` as "field: what you assumed". Arriving at the budget with honest flags is this door working; arriving with no card is it failing.
</budget>`;
}

/** Sent mid-turn, so the model reads it as the next thing the person said. */
export const BUDGET_STEER = `You have used all of this turn's tool calls. Do not call another tool. Write the json block now, from what you have already read, and put every file you did not open in \`assumed\` as "field: what you assumed". If likely_files is a guess, say so there.`;

/**
 * The second prompt when a stopped turn still has no block. The process keeps
 * the whole conversation — every tool result it already paid for — so this is
 * one model call, not a second tour of the repo.
 */
export const BUDGET_WRAPUP = `The turn hit its tool budget and was stopped before it wrote the block. Write the json block now, from the conversation above. Do not call a tool. Every field you did not verify goes in \`assumed\`.`;

/** Long paths and queries are clipped: a status line is one line, not a paragraph. */
const clip = (value: string, max: number): string => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * The label for one tool call, built from the tool's own name and arguments.
 * pi emits `tool_execution_start` with both, so the panel can say what is
 * happening instead of guessing at a phase. An unknown tool keeps its raw
 * name: inventing a friendlier word for it would be the bug this replaced.
 */
export function toolLabel(tool: string, args: unknown): string {
  const fields = (args ?? {}) as Record<string, unknown>;
  const text = (key: string): string =>
    typeof fields[key] === "string" ? (fields[key] as string) : "";

  switch (tool) {
    case "read": {
      const path = text("path") || text("file_path");
      return path ? `Reading ${clip(path, 46)}` : "Reading a file";
    }
    case "grep": {
      const pattern = text("pattern") || text("query");
      return pattern ? `Searching the repo for “${clip(pattern, 32)}”` : "Searching the repo";
    }
    case "find": {
      const pattern = text("pattern");
      return pattern ? `Finding files matching “${clip(pattern, 32)}”` : "Finding files";
    }
    case "ls": {
      const path = text("path");
      return path ? `Listing ${clip(path, 46)}` : "Listing the repo";
    }
    case "web_search": {
      const query = text("query") || text("q");
      return query ? `Searching the web for “${clip(query, 32)}”` : "Searching the web";
    }
    case "web_fetch": {
      const url = text("url");
      if (!url) return "Fetching a page";
      try {
        return `Fetching ${clip(new URL(url).host, 40)}`;
      } catch {
        return `Fetching ${clip(url, 40)}`;
      }
    }
    default:
      return clip(tool, 40);
  }
}

export function buildPrompt(
  messages: ChatMessage[],
  brief = "",
  plan: Plan | null = null,
  board: BoardTicket[] = [],
  handoff: Handoff | string | null = null,
  mode?: PlanMode,
  budget = 0,
  workflow: StageWorkflow | null = null,
  attachments: string[] = [],
): string {
  // Notes are records for the panel (a handoff divider), not things either
  // person said. They are stored in the transcript but not replayed as speech.
  const conversation = messages.filter((message) => message.kind !== "note");
  const last = conversation.at(-1);
  const opening = last?.content ?? "";

  const transcript =
    conversation.length <= 1
      ? opening
      : `Conversation so far:\n\n${conversation
          .map((message) => `${message.role === "user" ? "Person" : "You"}: ${message.content}`)
          .join("\n\n")}\n\nRespond to the last message. Keep every earlier constraint.`;

  const parts: string[] = [];
  const carried = renderHandoff(
    typeof handoff === "string" ? { summary: handoff, conversationId: "earlier" } : handoff,
  );
  if (carried) parts.push(carried);
  parts.push(transcript);

  const draft = plan ? renderDraft(plan) : "";
  if (draft) parts.push(draft);
  const tickets = renderBoard(board);
  if (tickets) parts.push(tickets);
  const workflowBrief = workflow ? renderWorkflowBrief(workflow) : "";
  if (workflowBrief) parts.push(workflowBrief);
  const shots = renderScreenshots(attachments);
  if (shots) parts.push(shots);
  if (brief.trim()) {
    parts.push(
      `<repo-index>\n${brief}\n</repo-index>\n\nThe index above is the repo as of the last commit. Trust it for paths and manifests; read a file only when the detail matters to a card.`,
    );
  }
  const directive = renderMode(mode);
  if (directive) parts.push(directive);
  const limit = renderBudget(budget);
  if (limit) parts.push(limit);
  return parts.join("\n\n");
}

/**
 * Why this turn exists. A typed line is not a conversation opener: there is no
 * transcript behind it, no agreed shape, and one turn to get to cards the drafts
 * dialog can act on. Saying so in the prompt is the difference between the
 * planner asking three good questions and asking the person to explain
 * themselves first.
 */
export function renderMode(mode?: PlanMode): string {
  if (mode !== "new-task") return "";

  return `<new-task>
The person described the work in one box and has not left it. That description is the whole context: there is no earlier conversation, no goal, no scope and no acceptance criteria behind it.

- Do not send them away to write a better description. You have the repo; read it.
- Ask at most three questions, and only where the repo cannot answer. Everything else is a draft plus an \`assumed\` line.
- Draft in this same turn. The cards are shown to the person in the same dialog they typed into, with every field editable, and they confirm or discard them there. An unanswered question is what the person is about to decide, not a reason to withhold the card.
- A guess with a flag is better here than a question, because the person can edit a card and cannot edit a conversation.
- The reply is one or two sentences about the choice you made. Do not tell them where to go to find the card: it is already in front of them.
</new-task>`;
}

/**
 * The context the new chat starts with. The summary is inline because the
 * planner's tools can read files but not the local database; the old id is a
 * reference to the full record, never a substitute for the content.
 */
export function renderHandoff(handoff: Handoff | null | undefined): string {
  const summary = handoff?.summary.trim();
  if (!handoff || !summary) return "";

  const count = handoff.messageCount
    ? ` It compresses ${handoff.messageCount} earlier message${handoff.messageCount === 1 ? "" : "s"}.`
    : "";

  return `<handoff from-conversation="${handoff.conversationId}">
This chat continues from an earlier conversation. The summary below is what carries over.${count} The full transcript still exists in the local SQLite database under conversation id ${handoff.conversationId}. You cannot query SQLite with your tools, so the summary is the record you have; the id is only a reference for the person.

<summary>
${summary}
</summary>
</handoff>`;
}

export interface FallbackHandoffOptions {
  messages: ChatMessage[];
  plan?: Plan | null;
  board?: BoardTicket[];
  conversationId: string;
  priorSummary?: string | null;
}

/** The first message, the last four turns, the draft, the board, and the old id. */
const messageLine = (message: ChatMessage): string =>
  `${message.role === "user" ? "Person" : "You"}: ${message.content}`;

export function fallbackHandoff(options: FallbackHandoffOptions): string {
  const messages = options.messages.filter((message) => message.kind !== "note");

  // Group a turn as a person message plus whatever the planner said back, so
  // "last 4 turns" means four exchanges rather than four rows.
  const turns: ChatMessage[][] = [];
  for (const message of messages) {
    if (message.role === "user" || turns.length === 0) turns.push([message]);
    else turns.at(-1)!.push(message);
  }

  const tail = turns.slice(-4).flat();
  const first = messages[0];
  const sections = [
    `Fallback handoff from conversation ${options.conversationId}. The model summary could not be produced, so this is a deterministic record of the old chat.`,
  ];

  if (options.priorSummary?.trim()) {
    sections.push(`Context inherited from an earlier handoff:\n${options.priorSummary.trim()}`);
  }
  if (first && !tail.includes(first)) sections.push(`First message:\n${messageLine(first)}`);
  if (tail.length > 0) sections.push(`Last 4 turns:\n${tail.map(messageLine).join("\n")}`);

  if (options.plan && options.plan.cards.length > 0) {
    const cards = options.plan.cards
      .map((card) =>
        [
          `- ${oneLine(card.title)}`,
          `  goal: ${oneLine(card.goal)}`,
          `  acceptance: ${oneLine(card.acceptance)}`,
          `  likely_files: ${card.likely_files.join(", ") || "none yet"}`,
          `  context: ${(card.context ?? []).map(oneLine).join("; ") || "none"}`,
        ].join("\n"),
      )
      .join("\n");
    sections.push(`Draft plan on the table:\n${cards}`);
  }

  const board = (options.board ?? []).filter((ticket) => ticket.state !== "cancelled");
  if (board.length > 0) {
    sections.push(
      `Board tickets:\n${board
        .map((ticket) => `- ${ticket.id} [${ticket.state}] ${oneLine(ticket.title)}`)
        .join("\n")}`,
    );
  }

  sections.push(`Full transcript conversation id: ${options.conversationId}`);
  return sections.join("\n\n");
}

/**
 * The board, as the planner needs it: what already exists, so it stops
 * re-proposing work the person already accepted. Titles only — the cards it
 * wrote are in the transcript, and the full tickets are the board's business,
 * not the planner's.
 */
export function renderBoard(board: BoardTicket[]): string {
  const open = board.filter((ticket) => ticket.state !== "cancelled");
  if (open.length === 0) return "";

  const lines = open
    .map((ticket) => `- ${ticket.id} [${ticket.state}] ${oneLine(ticket.title)}`)
    .join("\n");

  return `<board>\nTickets that already exist on this board:\n\n${lines}\n</board>\n\nThese are accepted work. Do not propose any of them again, and do not re-ask a question they already answer.`;
}

/** Long fields are clipped: a prompt that grows with every card is a slow turn. */
const FIELD_LIMIT = 400;

const oneLine = (value: string): string => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > FIELD_LIMIT ? `${text.slice(0, FIELD_LIMIT - 1)}…` : text;
};

/** A context fact may be long, but it must not end in the middle of a word. */
const clipContext = (value: string, limit: number): string => {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const head = lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${head.trimEnd()}…`;
};

/**
 * The cards already on the table, rendered so the next turn edits them instead
 * of writing them again from scratch. The prose transcript is not enough: it
 * carries what was said, not what was drafted.
 */
export function renderDraft(plan: Plan): string {
  if (plan.cards.length === 0 && plan.questions.length === 0) return "";

  const questions = plan.questions
    .map((question) =>
      [
        `- id: ${question.id}`,
        `  question: ${oneLine(question.text)}`,
        `  evidence: ${question.derived ? (question.evidence ?? "from the repo") : "your guess"}`,
        ...question.options.map(
          (option) =>
            `  option ${option.id}${option.recommended ? " (recommended)" : ""}: ${oneLine(
              option.label,
            )} — ${oneLine(option.cost)}`,
        ),
        ...(question.options.length === 0 ? ["  options: none yet"] : []),
      ].join("\n"),
    )
    .join("\n");

  // The contract says two cards whose likely files intersect are one card,
  // but a model can write both before it reads that line. Name the exact
  // overlap on every turn so the next edit has to resolve it.
  const overlapNotes = new Map<string, string[]>();
  for (let first = 0; first < plan.cards.length; first += 1) {
    for (let second = first + 1; second < plan.cards.length; second += 1) {
      const left = plan.cards[first]!;
      const right = plan.cards[second]!;
      const shared = left.likely_files.filter((file) => right.likely_files.includes(file));
      if (shared.length === 0) continue;
      const note = `SAME FILES as ${right.id}: ${shared.join(", ")}. They cannot run in parallel; make one card or sequence them.`;
      overlapNotes.set(left.id, [...(overlapNotes.get(left.id) ?? []), note]);
      const reverse = `SAME FILES as ${left.id}: ${shared.join(", ")}. They cannot run in parallel; make one card or sequence them.`;
      overlapNotes.set(right.id, [...(overlapNotes.get(right.id) ?? []), reverse]);
    }
  }

  const cards = plan.cards
    .map((card) =>
      [
        `- id: ${card.id}`,
        `  title: ${oneLine(card.title)}`,
        `  goal: ${oneLine(card.goal)}`,
        `  out_of_scope: ${oneLine(card.out_of_scope)}`,
        `  acceptance: ${oneLine(card.acceptance)}`,
        // The cap is a rule in the contract, and this is the loop that makes it
        // hold: a card over the line is named on every turn until it is split,
        // so the planner sees its own size where it edits the card.
        ...(acceptanceChecks(card.acceptance).length > MAX_CARD_CHECKS
          ? [
              `  TOO BIG: ${acceptanceChecks(card.acceptance).length} checks, at most ${MAX_CARD_CHECKS} per card. Split this into cards that each prove one behaviour.`,
            ]
          : []),
        ...(overlapNotes.get(card.id)?.map((note) => `  FILES OVERLAP: ${note}`) ?? []),
        `  likely_files: ${card.likely_files.join(", ") || "none yet"}`,
        `  context: ${(card.context ?? []).map(oneLine).join("; ") || "none"}`,
        `  thinking: ${card.thinking ?? "default"}`,
        `  assumed: ${card.assumed.map(oneLine).join("; ") || "none"}`,
        `  decided: ${card.decided.map(oneLine).join("; ") || "none"}`,
      ].join("\n"),
    )
    .join("\n");

  const parts: string[] = [];
  if (questions) {
    parts.push(`Questions you asked that the person has not answered yet:\n\n${questions}`);
  }
  if (cards) {
    parts.push(`The cards on the table right now, from earlier turns:\n\n${cards}`);
  }

  return `<draft-plan>\n${parts.join("\n\n")}\n</draft-plan>\n\nYour json block replaces this draft: keep the id of every card you still want, leave out the ones you are removing, and change only what the last message asks for.`;
}

/**
 * The screenshots are part of the brief, not decoration. The images themselves
 * ride with the prompt; these paths are how a later turn — or the coding agent
 * that picks the ticket up — opens the same picture after this process is gone.
 */
export function renderScreenshots(paths: string[]): string {
  if (paths.length === 0) return "";
  const one = paths.length === 1;
  return `<screenshots>
The person attached ${one ? "a screenshot" : `${paths.length} screenshots`} to this task. Look at ${one ? "it" : "them"} before drafting: ${one ? "it is" : "they are"} the reference for what the work should look like, and a card that contradicts the picture is wrong.

${paths.map((path) => `- ${path}`).join("\n")}

Do not copy these files into the repo or describe them as assets. They are a reference for the person's intent; the card is what the run will act on, and its \`likely_files\` are repo paths, not screenshot paths.
</screenshots>`;
}

const norm = (value: string): string => value.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Gives every card an id that survives turns. An id the model echoed wins; a
 * card with no id but a title that already exists keeps that card's id, which
 * is what happens when the model forgets to echo it; anything else is new.
 * Ids of removed cards are never reused, so "drop card 1" stays dropped.
 */
export function assignIds(plan: Plan, previous: Plan | null): Plan {
  const previousCards = previous?.cards ?? [];
  const known = new Set(previousCards.map((card) => card.id).filter(Boolean));
  const byTitle = new Map<string, string>();
  for (const card of previousCards.toReversed()) {
    if (card.id) byTitle.set(norm(card.title), card.id);
  }

  let next = 1;
  for (const card of previousCards) {
    const number = Number(String(card.id ?? "").replace(/^c/, ""));
    if (Number.isInteger(number)) next = Math.max(next, number + 1);
  }

  const used = new Set<string>();
  const mint = (): string => {
    let id = `c${next++}`;
    while (used.has(id) || known.has(id)) id = `c${next++}`;
    return id;
  };

  const cards = plan.cards.map((card) => {
    const wanted = [card.id, byTitle.get(norm(card.title))].find(
      (id) => Boolean(id) && known.has(id as string) && !used.has(id as string),
    );
    const id = wanted ?? mint();
    used.add(id);
    return { ...card, id };
  });

  return { ...plan, cards };
}

function buildSummaryPrompt(options: SummaryOptions): string {
  const messages = options.messages.filter((message) => message.kind !== "note");
  const sections = [
    `<conversation-transcript>\n${messages
      .map((message) => `${message.role === "user" ? "Person" : "You"}: ${message.content}`)
      .join("\n\n")}\n</conversation-transcript>`,
  ];

  if (options.priorSummary?.trim()) {
    sections.push(`<inherited-summary>\n${options.priorSummary.trim()}\n</inherited-summary>`);
  }

  if (options.plan && options.plan.cards.length > 0) {
    sections.push(
      `<draft-plan>\n${options.plan.cards
        .map((card) =>
          [
            `- ${oneLine(card.title)}`,
            `  goal: ${oneLine(card.goal)}`,
            `  out_of_scope: ${oneLine(card.out_of_scope)}`,
            `  acceptance: ${oneLine(card.acceptance)}`,
            `  likely_files: ${card.likely_files.join(", ") || "none yet"}`,
            `  context: ${(card.context ?? []).map(oneLine).join("; ") || "none"}`,
          ].join("\n"),
        )
        .join("\n")}\n</draft-plan>`,
    );
  }

  const board = (options.board ?? []).filter((ticket) => ticket.state !== "cancelled");
  if (board.length > 0) {
    sections.push(
      `<board>\n${board
        .map((ticket) => `- ${ticket.id} [${ticket.state}] ${oneLine(ticket.title)}`)
        .join("\n")}\n</board>`,
    );
  }

  return `${sections.join("\n\n")}\n\nWrite the handoff summary now.`;
}

interface HarnessOptions {
  repoRoot: string;
  command: string;
  timeoutMs: number;
  thinking?: ThinkingLevel;
  systemPrompt: string;
  prompt: string;
  id: string;
  /** Images sent with the prompt, as pi's prompt command takes them. */
  images?: AttachmentImage[];
  /** Zero means the turn is not bounded. */
  budget?: number;
  onStatus?: (status: TurnStatus) => void;
  onStats?: (stats: TurnStats) => void;
}

/** One harness process, one prompt, and the text it produced. */
async function runHarness(options: HarnessOptions): Promise<string> {
  const spawnedAt = Date.now();
  let firstEventMs: number | null = null;
  let toolCalls = 0;
  let toolErrors = 0;
  const spoken = () => {
    // The first record the process writes is the only honest answer to "is it
    // alive yet"; the synthetic `Thinking` below is ours, not the harness's.
    if (firstEventMs === null) firstEventMs = Date.now() - spawnedAt;
  };

  const child = spawn(
    options.command,
    [
      "--mode",
      "rpc",
      "--no-session",
      "--no-mcp",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--extension",
      EXTENSION.href,
      "--tools",
      TOOLS,
      "--system-prompt",
      options.systemPrompt,
      ...thinkingArgs(options.thinking),
    ],
    { cwd: options.repoRoot, stdio: ["pipe", "pipe", "pipe"] },
  );

  let text = "";
  let stderr = "";
  let timedOut = false;
  /** The trace of this turn, bounded and carried on every status event. */
  let actions: AgentAction[] = [];

  /** Zero means the turn is not bounded. */
  const budget = options.budget ?? 0;
  let steered = false;
  let stopped = false;
  let wrapped = false;

  /**
   * A turn can be steered and then stopped, so the stop is what gets recorded:
   * `hard` is the only value that means the budget did not land.
   */
  const capped = (): BudgetStop | null => (stopped ? "hard" : steered ? "steer" : null);

  /**
   * One command to the live process. It stays open after `agent_settled`, which
   * is the point: the conversation still holds every tool result, so a wrap-up
   * costs one model call and no reads.
   */
  const send = (record: Record<string, unknown>): void => {
    if (child.killed) return;
    try {
      child.stdin.write(`${JSON.stringify(record)}\n`);
    } catch {
      // The process is already gone; `exit` is where that is handled.
    }
  };

  // A harness that dies between commands would otherwise throw EPIPE out of a
  // write and become an unhandled error instead of the turn it belongs to.
  child.stdin.on("error", () => {});

  const stats = (): TurnStats => ({
    firstEventMs,
    harnessMs: Date.now() - spawnedAt,
    toolCalls,
    toolErrors,
    promptChars: options.systemPrompt.length + options.prompt.length,
    outputChars: text.length,
    toolBudget: budget,
    capped: capped(),
  });

  // The model is between tool calls or about to make one: that gap is the only
  // honest meaning of "thinking", and it is where every turn starts. The status
  // carries the trace so the panel and the wizard can fold the same rows open.
  const report = (label: string, tool: string | null): void => {
    options.onStatus?.({ label, tool, actions });
  };
  report("Thinking", null);

  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });

    // Split on LF only. `readline` also splits on U+2028/U+2029, which are
    // legal inside JSON strings and would corrupt long messages.
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;

        let record: {
          type?: string;
          assistantMessageEvent?: { type?: string; delta?: string };
          toolName?: string;
          args?: unknown;
          result?: unknown;
          isError?: boolean;
        };
        try {
          record = JSON.parse(line) as typeof record;
        } catch {
          continue;
        }

        // Text deltas are not status. The planner narrates before it calls a
        // tool ("I'll read that file"), so mapping prose to a label makes the
        // line flicker Writing → Reading → Thinking within one turn.
        if (
          record.type === "message_update" &&
          record.assistantMessageEvent?.type === "text_delta"
        ) {
          spoken();
          text += record.assistantMessageEvent.delta ?? "";
        }

        if (record.type === "tool_execution_start" && record.toolName) {
          spoken();
          toolCalls += 1;
          const label = toolLabel(record.toolName, record.args);
          actions = startAction(actions, {
            tool: record.toolName,
            label,
            detail: actionDetail(record.toolName, record.args),
          });
          report(label, record.toolName);

          // Counted on the start of the call, not its end: the model finishes
          // this one and reads the steer at its next step, instead of being cut
          // off in the middle of a read.
          if (budget > 0 && !steered && toolCalls >= budget) {
            steered = true;
            send({ id: "budget-steer", type: "steer", message: BUDGET_STEER });
            report("Budget spent — writing the card", null);
          } else if (budget > 0 && !stopped && toolCalls > budget + BUDGET_OVERTUN) {
            // A steer is a request. Three calls past it means it was not read,
            // and the only guarantee left is the one the process cannot ignore.
            stopped = true;
            send({ id: "budget-stop", type: "abort" });
            report("Stopping the turn", null);
          }
        }

        // The tool is done and the model is thinking about what it found.
        if (record.type === "tool_execution_end") {
          if (record.isError) toolErrors += 1;
          actions = finishAction(actions, {
            isError: Boolean(record.isError),
            output: record.isError ? toolResultText(record.result) : "",
          });
          report("Thinking", null);
        }

        // `agent_end` is not the end: retries and compaction can follow.
        if (record.type === "agent_settled") {
          // A stopped turn may have no block yet, and the process still holds
          // the whole conversation: one no-tool prompt is cheaper than a new
          // turn that reads the same files again.
          if (stopped && !wrapped && !hasPlanBlock(text)) {
            wrapped = true;
            report("Writing the card", null);
            send({ id: "budget-wrapup", type: "prompt", message: BUDGET_WRAPUP });
          } else {
            child.stdin.end();
          }
        }
      }
    });

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new OrchestratorError("harness", `${options.command}: ${error.message}`));
    });

    child.on("exit", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new OrchestratorError("timeout", "the orchestrator timed out"));
      if (code !== 0 && !text.trim()) {
        const tail = stderr.trim().split("\n").slice(-3).join(" ");
        return reject(
          new OrchestratorError("harness", `${options.command} exited ${code}: ${tail}`),
        );
      }
      resolve();
    });

    child.stdin.write(
      JSON.stringify({
        id: options.id,
        type: "prompt",
        message: options.prompt,
        ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
      }) + "\n",
    );
  });

  await done;
  options.onStats?.(stats());
  return text;
}

/** The dedicated compression pass, isolated from planning so it can fail safely. */
export async function summarizeConversation(options: SummaryOptions): Promise<string> {
  const text = await runHarness({
    repoRoot: options.repoRoot,
    command: options.command ?? process.env.ZELIO_HARNESS ?? "pi",
    timeoutMs: options.timeoutMs ?? SUMMARY_TIMEOUT_MS,
    thinking:
      options.thinking ??
      resolveThinkingLevel(process.env.ZELIO_PLANNER_THINKING, "ZELIO_PLANNER_THINKING", "high"),
    systemPrompt: SUMMARY_PROMPT,
    prompt: buildSummaryPrompt(options),
    id: "summary-1",
    onStatus: options.onStatus,
  });

  const summary = text.trim();
  if (!summary) throw new OrchestratorError("output", "the summariser returned nothing");
  return summary;
}

export async function runOrchestrator(options: RunOptions): Promise<Plan> {
  const budget = resolvePlannerBudget(options.mode, options.budget);

  const text = await runHarness({
    repoRoot: options.repoRoot,
    command: options.command ?? process.env.ZELIO_HARNESS ?? "pi",
    timeoutMs: options.timeoutMs ?? 240_000,
    thinking:
      options.thinking ??
      resolveThinkingLevel(process.env.ZELIO_PLANNER_THINKING, "ZELIO_PLANNER_THINKING", "high"),
    // The door decides who you are. A description in the dialog is a different
    // job from a conversation in the panel, and a mode flag on one prompt could
    // not grow one without dragging the other along.
    systemPrompt: options.mode === "new-task" ? NEW_TASK_PROMPT : ORCHESTRATOR_PROMPT,
    prompt: buildPrompt(
      options.messages,
      options.brief ?? "",
      options.plan ?? null,
      options.board ?? [],
      options.handoff ?? null,
      options.mode,
      budget,
      options.workflow ?? null,
      absoluteAttachments(options.repoRoot, options.attachments ?? []),
    ),
    images: options.images,
    budget,
    id: "plan-1",
    onStatus: options.onStatus,
    onStats: options.onStats,
  });

  const plan = parsePlan(text);
  return validatePlan(assignIds(plan, options.plan ?? null));
}

/**
 * What the person is told when the model wrote the block and wrote it wrong.
 * It is the turn's error, so it travels the way a timeout does: red line, the
 * wording of the turn still in the box, one click to send it again.
 */
const UNREADABLE_PLAN =
  "the planner wrote a plan block that could not be read, so nothing was drafted";

/**
 * The model is told to end with one fenced json block; everything before it is
 * prose for the person. It does not always comply, and the two ways it misses
 * are not the same miss.
 *
 * A greeting gets answered in words and the block is simply missing, so a turn
 * with no block is read as a conversation turn with no cards — not as a
 * failure. Refusing to show the agent's own answer was the bug: it reported a
 * broken agent for what was a perfectly good reply.
 *
 * A block that is *there* and will not parse is the other case: the model meant
 * to write the plan and wrote it wrong, and the turn has nothing to say to the
 * person. Reading it back as prose put several thousand characters of
 * narration and half-written JSON on screen as if the planner had said it —
 * under "not enough to go on", which was true of the parser, not of the
 * description. That is a failed turn, and it is reported as one.
 */
export function parsePlan(text: string): Plan {
  const blocks = fencedBlocks(text);
  for (const candidate of candidates(text)) {
    const plan = readPlanBody(candidate);
    if (plan) return plan;
  }

  if (blocks.length > 0) throw new OrchestratorError("output", UNREADABLE_PLAN);

  const reply = text.trim();
  if (!reply) throw new OrchestratorError("output", "the orchestrator returned nothing");
  return { reply, questions: [], cards: [] };
}

/**
 * Whether the text already carries a block the parser will accept. Used to
 * decide if a stopped turn still needs its wrap-up, so the test is "the parser
 * would take this", never "it looks like the model tried".
 */
export function hasPlanBlock(text: string): boolean {
  return candidates(text).some((candidate) => readPlanBody(candidate) !== null);
}

/** Every place the plan could be, best guess first: the last fenced block wins. */
function candidates(text: string): string[] {
  const slice = braceSlice(text);
  return [...fencedBlocks(text).toReversed(), ...(slice === null ? [] : [slice])];
}

/**
 * The fenced blocks that could be the plan, in the order they were written. The
 * last one wins: when the prompt shows an example, the real answer comes after
 * it. Some models drop the fence or upper-case the language tag, so the body is
 * tried on its merits rather than by its tag.
 */
function fencedBlocks(text: string): string[] {
  const blocks: string[] = [];
  for (const match of text.matchAll(/```[ \t]*([A-Za-z0-9_-]*)[ \t]*\r?\n([\s\S]*?)(?:```|$)/g)) {
    const body = (match[2] ?? "").trim();
    if (body.startsWith("{")) blocks.push(body);
  }
  return blocks;
}

/**
 * The whole message as one block, for a model that forgot the fence. Tried
 * last, and never counted as an attempted block: prose that happens to contain
 * braces is not a plan, so it must not fail a chat turn.
 */
function braceSlice(text: string): string | null {
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  return open !== -1 && close > open ? text.slice(open, close + 1) : null;
}

/** One block, as a plan, or null when it is not one. */
function readPlanBody(candidate: string): Plan | null {
  const body = asObject(candidate) ?? asObject(stripTrailingCommas(candidate));
  if (!body) return null;
  return {
    reply: typeof body.reply === "string" ? body.reply : "",
    questions: normaliseQuestions(body.questions),
    cards: Array.isArray(body.cards) ? body.cards.map(normaliseCard) : [],
  };
}

function asObject(candidate: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/**
 * The one repair worth making. Models write their block the way JavaScript
 * allows it, and a single comma before a closing brace costs the whole turn:
 * `JSON.parse` refuses the block, and a card the person could have edited is
 * thrown away over punctuation. Only a comma that sits outside a string and is
 * followed by `}` or `]` is dropped, so no value is ever rewritten.
 */
function stripTrailingCommas(text: string): string {
  let out = "";
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
      out += char;
      continue;
    }
    if (char === ",") {
      let next = index + 1;
      while (next < text.length && /\s/.test(text[next]!)) next += 1;
      if (text[next] === "}" || text[next] === "]") continue;
    }
    out += char;
  }
  return out;
}

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const asText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/**
 * A question the planner asked and the person has not answered. Three is a
 * conversation; four is a form. The clamp lives here rather than in the prompt
 * because a prompt is a request and a parser is a guarantee.
 */
export const MAX_QUESTIONS = 3;
const MAX_OPTIONS = 4;

interface QuestionCandidate {
  id: string;
  text: string;
  options: PlanningOption[];
  derived: boolean;
  evidence?: string;
}

/**
 * Options are the reason a question can be answered in one click, so the two
 * ways an option can be useless are removed: one with no label, and one with no
 * cost. A question that loses its choice is not a question any more.
 */
function normaliseOptions(value: unknown): PlanningOption[] {
  const kept: PlanningOption[] = [];
  for (const raw of Array.isArray(value) ? value : []) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const body = raw as Partial<PlanningOption>;
    const label = asText(body.label);
    const cost = asText(body.cost);
    if (!label || !cost) continue;
    kept.push({ id: asText(body.id), label, cost, recommended: body.recommended === true });
    if (kept.length === MAX_OPTIONS) break;
  }

  // Two recommendations is the same as none: the point is a default, not a tie.
  let recommended = false;
  for (const option of kept) {
    option.recommended = option.recommended && !recommended;
    if (option.recommended) recommended = true;
  }
  return kept;
}

/**
 * Questions arrive from a model that drifts, and a bare string arrives from
 * every conversation stored before options existed. Both are read here, so the
 * parser is the only place that has to know about the old shape.
 */
export function normaliseQuestions(value: unknown): PlanningQuestion[] {
  if (!Array.isArray(value)) return [];

  const kept: QuestionCandidate[] = [];
  for (const raw of value) {
    if (kept.length === MAX_QUESTIONS) break;

    if (typeof raw === "string") {
      const text = raw.trim();
      if (text) kept.push({ id: "", text, options: [], derived: false });
      continue;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;

    const body = raw as Partial<PlanningQuestion> & { options?: unknown };
    const text = asText(body.text);
    if (!text) continue;

    // No options at all is the legacy shape and stays a question. Options that
    // were offered and did not survive are a question with nothing to click.
    const supplied = Array.isArray(body.options) && body.options.length > 0;
    const options = supplied ? normaliseOptions(body.options) : [];
    if (supplied && options.length < 2) continue;

    const evidence = asText(body.evidence);
    kept.push({
      id: asText(body.id),
      text,
      options,
      derived: body.derived === true,
      ...(evidence ? { evidence } : {}),
    });
  }

  // Ids are the server's, for the same reason card ids are: an answer posted
  // back has to name the thing this render showed.
  const questions: PlanningQuestion[] = [];
  kept.forEach((question, index) => {
    const id = question.id || `q${index + 1}`;
    questions.push({
      id,
      text: question.text,
      derived: question.derived,
      ...(question.evidence ? { evidence: question.evidence } : {}),
      options: question.options.map((option, optionIndex) => ({
        id: option.id || `${id}o${optionIndex + 1}`,
        label: option.label,
        cost: option.cost,
        recommended: option.recommended,
      })),
    });
  });
  return questions;
}

export function normaliseCard(card: Partial<DraftCard>): DraftCard {
  const thinking = parseThinkingLevel(typeof card.thinking === "string" ? card.thinking : null);
  return {
    // Empty here is normal: the server hands out ids, the model only echoes them.
    id: String(card.id ?? "").trim(),
    title: String(card.title ?? "").trim(),
    goal: String(card.goal ?? "").trim(),
    out_of_scope: String(card.out_of_scope ?? "").trim(),
    acceptance: String(card.acceptance ?? "").trim(),
    likely_files: asStrings(card.likely_files),
    context: asStrings(card.context)
      .map((line) => clipContext(line, MAX_CONTEXT_CHARS))
      .filter(Boolean)
      .slice(0, MAX_CARD_CONTEXT),
    rationale: String(card.rationale ?? "").trim(),
    assumed: asStrings(card.assumed),
    decided: asStrings(card.decided),
    ...(thinking ? { thinking } : {}),
  };
}

/** Rejects a plan the board could not act on, rather than storing a broken card. */
export function validatePlan(plan: Plan): Plan {
  if (plan.cards.length > MAX_CARDS) {
    throw new OrchestratorError(
      "output",
      `the plan asked for ${plan.cards.length} cards; the cap is ${MAX_CARDS}`,
    );
  }

  for (const card of plan.cards) {
    for (const field of ["title", "goal", "out_of_scope", "acceptance"] as const) {
      if (!card[field]) {
        throw new OrchestratorError("output", `a card is missing ${field}`);
      }
    }
  }

  return plan;
}
