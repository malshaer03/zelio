import { absoluteAttachments, type AttachmentImage } from "../attachments.js";
import { normaliseVerify } from "../db/db.js";
import { actionDetail, finishAction, startAction } from "../run/actions.js";
import { resolveThinkingLevel, parseThinkingLevel, type ThinkingLevel } from "../run/thinking.js";
import type { AgentAction } from "../run/types.js";
import { renderWorkflowBrief, type StageWorkflow } from "../run/workflow.js";
import { normaliseCardSkills } from "../run/skills.js";
import { NEW_TASK_INTAKE_PROMPT, NEW_TASK_PROMPT } from "./new-task-prompt.js";
import {
  MAX_CARD_CHECKS,
  MAX_CARD_CONTEXT,
  MAX_CONTEXT_CHARS,
  acceptanceChecks,
} from "./contract.js";
import { CHAT_PROMPT, ORCHESTRATOR_PROMPT, SUMMARY_PROMPT } from "./prompt.js";
import { PiPlannerSession } from "./pi-session.js";
import type { PlannerFactory, PlannerRequest, PlannerSession } from "./session.js";
import type {
  ChatMessage,
  DeveloperBrief,
  DraftCard,
  Handoff,
  LinkedBoardBrief,
  Plan,
  PlanMode,
  PlanningOption,
  PlanningQuestion,
  ResearchFinding,
  TurnStatus,
} from "./types.js";
import { MAX_RESEARCH, normaliseResearch as normaliseResearchQuestions } from "./research.js";

/** Research questions are parsed by the module that runs them. */
export { MAX_RESEARCH, normaliseResearchQuestions };

export { toolLabel } from "./pi-session.js";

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
  /**
   * What the model wrote, when the failure is in that text. The planner runs on
   * an ephemeral session, so this is the only copy: without it an unreadable
   * block can be described but never looked at.
   */
  output: string | null;

  constructor(kind: "harness" | "timeout" | "output", message: string, output?: string) {
    super(message);
    this.name = "OrchestratorError";
    this.kind = kind;
    this.output = output ?? null;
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
  /** How the budget or the clock ended the turn, or null when neither had to. */
  capped: BudgetStop | null;
  /** Tool calls the turn made, as the transcript's activity card shows them. */
  actions?: { tool: string; label: string; isError?: boolean }[];
}

/**
 * `steer` is the model being told to write the block; `hard` is the process
 * being stopped because it kept calling tools anyway. The first is the budget
 * working; the second is the budget failing safely. `clock-steer` and `clock`
 * are the same two for the wall clock: warned, and stopped to write the card
 * from what it had read. A card whose turn was stopped is a card written in a
 * hurry, and these let the board count them.
 */
export type BudgetStop = "steer" | "hard" | "clock-steer" | "clock";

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
  /** What the intake's scouts found; the draft reads it as already read. */
  research?: ResearchFinding[];
  /**
   * Project repos on this board. The intake and the draft are both told each one.
   */
  linkedBoards?: LinkedBoardBrief[];
  /** Defaults to ZELIO_HARNESS or `pi`. */
  command?: string;
  /** A harness-neutral planner session; the command is the fallback. */
  planner?: PlannerFactory;
  /** The selected model for this turn, when the harness takes one. */
  model?: string;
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
   * The developer run the cards will start. The planner chooses each card's
   * model from its list and its effort against its default; absent, a card
   * names no model.
   */
  developer?: DeveloperBrief | null;
  /**
   * Called as the harness reports what the planner is doing. The panel prints
   * these lines, so they come from tool events and never from a phase name.
   */
  onStatus?: (status: TurnStatus) => void;
  /** Everything the turn cost, reported once when the harness exits. */
  onStats?: (stats: TurnStats) => void;
  /** Reply text as it arrives, for surfaces that stream (chat mode). */
  onText?: (delta: string) => void;
}

export interface SummaryOptions {
  repoRoot: string;
  messages: ChatMessage[];
  plan?: Plan | null;
  board?: BoardTicket[];
  /** A summary this conversation inherited, so a second handoff does not lose it. */
  priorSummary?: string | null;
  command?: string;
  planner?: PlannerFactory;
  model?: string;
  timeoutMs?: number;
  /** Defaults to high for the same reason the planner does. */
  thinking?: ThinkingLevel;
  onStatus?: (status: TurnStatus) => void;
  /** Everything the turn cost, reported once when the harness exits. */
  onStats?: (stats: TurnStats) => void;
}

/** A planning pass the caller did not give a clock to. The board always does. */
export const PLANNER_TIMEOUT_MS = 240_000;

/** A summary is allowed to take a while, but never as long as a planning turn. */
export const SUMMARY_TIMEOUT_MS = 30_000;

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
 * The intake pass reads nothing: the description and the repo index decide
 * whether to ask. The scouts that read the repo started with the request.
 */
export const DEFAULT_INTAKE_TOOL_BUDGET = 0;

/**
 * The draft pass with no research: the wizard reads the repo itself, so it
 * needs the room to trace a change end to end. Twelve, down from thirty, because
 * the scouts now do the wide reading and the draft confirms what it cites.
 */
export const DEFAULT_NEW_TASK_TOOL_BUDGET = 12;

/**
 * The draft pass when every scout answered: the findings are the wide reading,
 * so the draft only confirms what it cites and traces what they left open. Two
 * was too few to do either — a draft that found a second cause had to write the
 * card from a guess — and the whole turn uses well under half its deadline.
 */
export const DRAFT_WITH_RESEARCH_TOOL_BUDGET = 6;

/**
 * Whether the scouts did the reading the short draft budget assumes. One failed
 * or timed-out scout leaves a hole the draft has to read for itself, so it gets
 * the full budget, the same as a draft with no scouts at all.
 */
export function researchComplete(findings: readonly ResearchFinding[]): boolean {
  return (
    findings.length > 0 &&
    findings.every((finding) => finding.error === null && finding.answer.trim().length > 0)
  );
}

/**
 * The intake pass is a short decision, not the expensive reading. Its thinking
 * is capped here so five calls do not each spend a long reasoning round.
 */
export const INTAKE_THINKING_CAP: ThinkingLevel = "medium";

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
 * An explicit budget (a CLI flag, or a test) wins for every door. Otherwise each
 * door reads its own env var and falls back to its own default, so raising the
 * wizard's room does not also raise the chat's. The draft door's default depends
 * on whether scouts ran first.
 */
export function resolvePlannerBudget(
  mode: PlanMode | undefined,
  configured?: number,
  hasResearch = false,
): number {
  if (mode === "intake") return DEFAULT_INTAKE_TOOL_BUDGET;
  // Chat codes: no tool budget — the wall clock (timeout) is the bound, and a
  // budget-stop here would interrupt real work mid-edit.
  if (mode === "chat") return 0;
  if (configured !== undefined) return configured;
  if (mode === "new-task") {
    return resolveToolBudget(
      process.env.ZELIO_NEW_TASK_BUDGET,
      "ZELIO_NEW_TASK_BUDGET",
      hasResearch ? DRAFT_WITH_RESEARCH_TOOL_BUDGET : DEFAULT_NEW_TASK_TOOL_BUDGET,
    );
  }
  return resolveToolBudget(
    process.env.ZELIO_PLANNER_BUDGET,
    "ZELIO_PLANNER_BUDGET",
    DEFAULT_TOOL_BUDGET,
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
 * How much of a pass is left when the planner is told to write the block.
 * A tail, not a share of the time: a turn that finishes on its own is never
 * nudged, and only one about to be cut off is asked to wrap up.
 */
export const CLOCK_STEER_TAIL_MS = 35_000;

/**
 * How much of a pass is left when a turn that still has no block is stopped
 * and asked, without tools, to write it from what it read. The pass's deadline
 * is the person's wait, so the wrap-up has to fit inside it, not after it.
 */
export const CLOCK_STOP_TAIL_MS = 20_000;

/** When into a pass a turn with no block is stopped. A short pass keeps its last quarter. */
export function clockStopDelay(timeoutMs: number): number {
  return Math.max(timeoutMs - CLOCK_STOP_TAIL_MS, timeoutMs * 0.75);
}

/** When into a pass the warning goes out. A short pass is warned at its midpoint, not at once. */
export function clockSteerDelay(timeoutMs: number): number {
  return Math.max(timeoutMs - CLOCK_STEER_TAIL_MS, timeoutMs * 0.5);
}

/**
 * The wall clock, said in the prompt as the tool budget is.
 *
 * The limit is not lowered by saying it. A turn that cannot see its clock reads
 * a fourth file, thinks a fifth time, and is cut off with the card unwritten;
 * one that can see it spends the first minutes on evidence and keeps the last
 * for the block. A screenshot makes both passes slower, so this is the turn
 * that most needs to know.
 */
export function renderClock(timeoutMs: number): string {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return "";
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  const tail = Math.round((timeoutMs - clockSteerDelay(timeoutMs)) / 1000);
  return `<clock seconds="${seconds}">
You are planning this ticket against a wall clock of ${seconds} seconds, so balance quality and speed. Read what the card has to cite and think as much as it needs, no more: do not rush a card that needs evidence, and do not tour the repo for one that does not. A screenshot makes each model call slower.

If the turn is still going with about ${tail} seconds left you will be asked to write the block. Do it then, from what you have read, and put every file you did not open in \`assumed\`. If there is still no block near the end, the turn is stopped and you write it without tools; a card with honest flags beats no card.
</clock>`;
}

/** Sent mid-turn when the clock is mostly spent, so the model reads it as the person speaking. */
export const CLOCK_STEER = `Most of this turn's time is spent. Do not start another read or another round of thinking. Write the json block now, from what you have already read, and put every file you did not open in \`assumed\` as "field: what you assumed".`;

/**
 * The second prompt when a stopped turn still has no block. The process keeps
 * the whole conversation — every tool result it already paid for — so this is
 * one model call, not a second tour of the repo.
 */
export const BUDGET_WRAPUP = `The turn hit its tool budget and was stopped before it wrote the block. Write the json block now, from the conversation above. Do not call a tool. Every field you did not verify goes in \`assumed\`.`;

/** The same second prompt when it was the clock, not the budget, that stopped the turn. */
export const CLOCK_WRAPUP = `The turn ran out of time and was stopped before it wrote the block. Write the json block now, from the conversation above, briefly. Do not call a tool and do not think at length. Every field you did not verify goes in \`assumed\`.`;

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
  research: ResearchFinding[] = [],
  clockMs = 0,
  linkedBoards: LinkedBoardBrief[] = [],
  developer: DeveloperBrief | null = null,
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

  // Chat is deliberately board-free: no index brief, no ticket list, no draft,
  // no workflow or developer brief. What connects chat to the board later is a
  // tool surface (MCP), not this prompt.
  if (mode === "chat") {
    const parts = [transcript, renderMode(mode)];
    const clock = renderClock(clockMs);
    if (clock) parts.push(clock);
    return parts.join("\n\n");
  }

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
  const findings = mode === "new-task" ? renderResearch(research) : "";
  if (findings) parts.push(findings);
  const linked = renderLinkedBoards(mode, linkedBoards);
  if (linked) parts.push(linked);
  const workflowBrief = workflow ? renderWorkflowBrief(workflow) : "";
  if (workflowBrief) parts.push(workflowBrief);
  const run = renderDeveloperRun(mode, developer);
  if (run) parts.push(run);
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
  // The intake is one tool-free call; there is nothing to pace.
  const clock = mode === "intake" ? "" : renderClock(clockMs);
  if (clock) parts.push(clock);
  return parts.join("\n\n");
}

/**
 * Why this turn exists. A typed line is not a conversation opener: there is no
 * transcript behind it, no agreed shape, and one turn to get to cards the drafts
 * dialog can act on. Saying so in the prompt is the difference between the
 * planner asking three good questions and asking the person to explain
 * themselves first.
 */
/**
 * The reading, as the draft sees it: code search results for this repo and
 * scout answers for linked ones. A quoted line is treated as read; a failed
 * section is said so, and the draft reads for itself there.
 */
export function renderResearch(findings: ResearchFinding[]): string {
  if (findings.length === 0) return "";

  const sections = findings.map((finding) => {
    const answer = finding.answer.trim();
    const error = finding.error?.trim() ?? "";
    let body: string;
    if (answer && error) body = `${answer}\n\n(Partial: ${error})`;
    else if (answer) body = answer;
    else body = `Failed: ${error || "no answer was returned"}`;
    const where = finding.board ? `[${finding.board}] ` : "";
    return `### ${where}${finding.question.trim()}\n${body}`;
  });

  return `<research>
Before this turn the repository was read for this task: a code search of this repo, and scouts for any linked repo. Below are the files that matched, the lines that matched in them with path:line, what imports them, and the tests that cover them. A quoted line is evidence for that line only. When a changed value or setting needs tracing, open the source at each handoff on the affected path from its source through storage or transport to each consumer and runtime effect, including in a linked repo; do not infer the path from citations or read unrelated files. Otherwise open a file only for surrounding code, a failed section, or a fact none covers.

The search ranks matches; it does not decide which of two paths wins. When the task reports behaviour that more than one place can set or read — the UI, an API route, a CLI command, a stored row, a config file — open each one that matched before you write the card, and never scope out one that could cause what the person reported.

${sections.join("\n\n")}
</research>`;
}

/**
 * The project repos on this board, as each pass needs them. The intake gets
 * every repo with a line about it and names the ones the work may touch, so a
 * scout reads them before the draft. The draft gets the same repos with their
 * paths and writes the part that lives in one of them as its own card.
 */
/** A Pi board can list hundreds of models; the planner needs the choice, not the catalogue. */
export const MAX_BRIEFED_MODELS = 40;

/**
 * The developer run a card starts, so the planner can size it. The intake is a
 * short decision and drafts at most a small card, so it is told nothing and its
 * cards run on the profile's defaults.
 */
export function renderDeveloperRun(
  mode: PlanMode | undefined,
  developer: DeveloperBrief | null,
): string {
  if (!developer || mode === "intake") return "";
  const shown = developer.models.slice(0, MAX_BRIEFED_MODELS);
  const more = developer.models.length - shown.length;
  const models =
    shown.length > 0
      ? `Models this harness can run:\n${shown.map((model) => `- ${model}`).join("\n")}${
          more > 0 ? `\n(${more} more not listed)` : ""
        }`
      : "This harness listed no models, so do not set `model` on any card.";
  const skills = developer.skills ?? [];
  const skillList =
    skills.length > 0
      ? `\nSkills the person enabled, as id — name: description:\n${skills
          .map(
            (skill) =>
              `- ${skill.id} — ${skill.name}${skill.description ? `: ${skill.description}` : ""}`,
          )
          .join("\n")}`
      : "";
  return `<developer-run>
Each card you write is run by a developer agent on the \`${developer.harness}\` harness.
Default model: ${developer.model || "the harness default"}. Default thinking: ${developer.thinking}.
${models}${skillList}
</developer-run>`;
}

/**
 * A card's skills are ids the run will look up. One the planner invented, or
 * one not enabled when it drafted, is dropped; the rest take the store's name,
 * which is what the dialog shows.
 */
export function keepKnownSkills(plan: Plan, developer: DeveloperBrief | null | undefined): Plan {
  if (plan.cards.every((card) => !card.skills)) return plan;
  const known = new Map((developer?.skills ?? []).map((skill) => [skill.id, skill.name]));
  return {
    ...plan,
    cards: plan.cards.map((card) => {
      if (!card.skills) return card;
      const { skills: chosen, ...rest } = card;
      const skills = chosen
        .filter((skill) => known.has(skill.id))
        .map((skill) => ({ id: skill.id, name: known.get(skill.id) ?? skill.name }));
      return skills.length > 0 ? { ...rest, skills } : rest;
    }),
  };
}

/**
 * A card's model is a harness id the board will pass to `--model`. One the
 * harness did not list is the planner's invention, and a run on it fails at
 * spawn, so it is dropped and the card runs on the profile's model instead.
 */
export function keepListedModels(plan: Plan, developer: DeveloperBrief | null | undefined): Plan {
  const listed = new Set(developer?.models ?? []);
  if (plan.cards.every((card) => !card.model || listed.has(card.model))) return plan;
  return {
    ...plan,
    cards: plan.cards.map((card) => {
      if (!card.model || listed.has(card.model)) return card;
      const { model: _dropped, ...rest } = card;
      return rest;
    }),
  };
}

export function renderLinkedBoards(mode: PlanMode | undefined, boards: LinkedBoardBrief[]): string {
  if (boards.length === 0) return "";
  if (mode === "intake") {
    const lines = boards.map(
      (board) => `- ${board.name}${board.description ? ` — ${board.description}` : ""}`,
    );
    return `<project-repos>
This board also covers these repositories:
${lines.join("\n")}

If the work also needs a change in one of them, list its name in a top-level \`"boards"\` array in the json block so a scout reads it before the draft. Most work stays in the home repository: leave \`"boards"\` out then.
</project-repos>`;
  }
  if (mode !== "new-task") return "";
  const lines = boards.map(
    (board) =>
      `- ${board.name} — ${board.root}${board.description ? ` — ${board.description}` : ""}`,
  );
  return `<project-repos>
This board also covers these repositories. Each is a separate git repository with its own AGENTS.md:
${lines.join("\n")}

- Write the part that lives in one of them as its own card with \`"board": "<name>"\`. Its \`likely_files\`, \`context\` and \`verify\` are paths and commands relative to that repository's root, and follow its own AGENTS.md.
- A card without \`board\` runs in the home repository. One card never spans two repositories.
- Name the other card's change in \`context\` as a dependency. Each card stands alone: stub that change in this card's tests, and say in one card's acceptance who checks the whole flow end to end once both have landed.
- Findings labelled with a repository's name were read in that repository. For changed-value tracing, open files there by absolute path at each handoff on the affected path; otherwise open one only when a finding is missing a fact.
- If that repository turns out not to need a change, write no card for it and say so in \`reply\`.
</project-repos>`;
}

export function renderMode(mode?: PlanMode): string {
  if (mode === "chat") {
    return `<chat>
This thread is a standalone coding chat, separate from the board. There is no draft on the table and no ticket list behind you, by design.

- Reply in Markdown. No json block, no cards, no questions-as-options, no draft to confirm.
- When asked to build or fix something, DO it: edit files directly, run the relevant checks, and say what changed and how you verified it.
- Board work is reached elsewhere; your work here is the conversation and the code.
</chat>`;
  }
  if (mode === "intake") {
    return `<intake>
The person described the work in one box and has not left it. That description is the whole context.

- Ask only questions the person must answer (at most three), or return no questions.
- Write no cards and no research questions. The repository is already being read.
- The reply is one or two sentences about the decision you made.
</intake>`;
  }
  if (mode !== "new-task") return "";

  return `<new-task>
The person described the work in one box and has not left it. That description is the whole context: there is no earlier conversation, no goal, no scope and no acceptance criteria behind it.

- Do not send them away to write a better description. Use the research findings; trace changed values through the affected path by opening the source at each handoff, including linked repos. For other questions, read only missing facts, what surrounds a quoted line, or when findings are unavailable.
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
          `  verify: ${(card.verify ?? []).map((check) => `${check.label} → ${check.command}`).join("; ") || "none yet"}`,
          `  context: ${(card.context ?? []).map(oneLine).join("; ") || "none"}`,
          ...(card.plan?.trim() ? [`  plan: ${card.plan.trim()}`] : []),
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
        `  verify: ${(card.verify ?? []).map((check) => `${check.label} → ${check.command}`).join("; ") || "none yet"}`,
        `  context: ${(card.context ?? []).map(oneLine).join("; ") || "none"}`,
        ...(card.plan?.trim() ? [`  plan: ${card.plan.trim()}`] : []),
        ...(card.depends_on?.length ? [`  depends_on: ${card.depends_on.join(", ")}`] : []),
        `  thinking: ${card.thinking ?? "default"}`,
        `  model: ${card.model ?? "default"}`,
        `  skills: ${(card.skills ?? []).map((skill) => skill.id).join(", ") || "none"}`,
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

  // `depends_on` names cards as the model numbered them, so it follows them here.
  const renamed = new Map<string, string>();
  const cards = plan.cards.map((card) => {
    const wanted = [card.id, byTitle.get(norm(card.title))].find(
      (id) => Boolean(id) && known.has(id as string) && !used.has(id as string),
    );
    const id = wanted ?? mint();
    used.add(id);
    if (card.id && !renamed.has(card.id)) renamed.set(card.id, id);
    return { ...card, id };
  });

  return {
    ...plan,
    cards: pruneDependencies(
      cards.map((card) =>
        card.depends_on
          ? { ...card, depends_on: card.depends_on.map((id) => renamed.get(id) ?? id) }
          : card,
      ),
    ),
  };
}

/**
 * Keeps only dependencies the board can ever satisfy: another card in this list,
 * and no loop. Cards waiting on each other would all stay in Todo for good, so
 * the link that closes a loop is dropped.
 */
export function pruneDependencies(cards: DraftCard[]): DraftCard[] {
  const ids = new Set(cards.map((card) => card.id));
  const kept = new Map<string, string[]>();
  const reaches = (from: string, target: string): boolean =>
    from === target || (kept.get(from) ?? []).some((next) => reaches(next, target));
  return cards.map((card) => {
    if (!card.depends_on) return card;
    const waits: string[] = [];
    kept.set(card.id, waits);
    for (const id of new Set(card.depends_on)) {
      if (ids.has(id) && !reaches(id, card.id)) waits.push(id);
    }
    const { depends_on: _, ...rest } = card;
    return waits.length > 0 ? { ...rest, depends_on: waits } : rest;
  });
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
            `  verify: ${(card.verify ?? []).map((check) => `${check.label} → ${check.command}`).join("; ") || "none yet"}`,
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
  planner?: PlannerFactory;
  model?: string;
  timeoutMs: number;
  thinking?: ThinkingLevel;
  systemPrompt: string;
  prompt: string;
  id: string;
  /** Images sent with the prompt, as pi's prompt command takes them. */
  images?: AttachmentImage[];
  /** Zero means the turn is not bounded. */
  budget?: number;
  mode?: PlanMode;
  onStatus?: (status: TurnStatus) => void;
  onStats?: (stats: TurnStats) => void;
  onText?: (delta: string) => void;
}

export interface PlannerLoopOptions {
  id?: string;
  command?: string;
  systemPrompt?: string;
  prompt?: string;
  budget?: number;
  /** The door's mode: the intake is steered with its own, shorter message. */
  mode?: PlanMode;
  timeoutMs: number;
  onStatus?: (status: TurnStatus) => void;
  onStats?: (stats: TurnStats) => void;
  /** Reply deltas as they arrive; chat mode streams these to the person. */
  onText?: (delta: string) => void;
}

/** One session, one prompt, and the text it produced. */
export async function runPlannerSession(
  session: PlannerSession,
  options: PlannerLoopOptions,
): Promise<string> {
  const startedAt = Date.now();
  let firstEventMs: number | null = null;
  let toolCalls = 0;
  let toolErrors = 0;
  let text = "";
  let actions: AgentAction[] = [];
  let actionOutput = "";
  let timedOut = false;
  let exitCode: number | null = null;
  let exitStderr = "";
  /** Zero means the turn is not bounded. */
  const budget = options.budget ?? 0;
  let steered = false;
  let stopped = false;
  let wrapped = false;
  let clockSteered = false;
  let clockStopped = false;

  const spoken = () => {
    if (firstEventMs === null) firstEventMs = Date.now() - startedAt;
  };
  const capped = (): BudgetStop | null =>
    clockStopped
      ? "clock"
      : stopped
        ? "hard"
        : steered
          ? "steer"
          : clockSteered
            ? "clock-steer"
            : null;
  const stats = (): TurnStats => ({
    firstEventMs,
    harnessMs: Date.now() - startedAt,
    toolCalls,
    toolErrors,
    promptChars: (options.systemPrompt?.length ?? 0) + (options.prompt?.length ?? 0),
    outputChars: text.length,
    toolBudget: budget,
    capped: capped(),
    actions: actions.map((action) => ({
      tool: action.tool ?? "tool",
      label: action.label,
      ...(action.state === "failed" || action.state === "timed_out" ? { isError: true } : {}),
    })),
  });
  const report = (label: string, tool: string | null): void => {
    options.onStatus?.({ label, tool, actions });
  };
  report("Thinking", null);

  const timer = setTimeout(() => {
    timedOut = true;
    session.abort();
  }, options.timeoutMs);
  // The warning the prompt promised. It only asks the model to write the block;
  // the abort above is still the ceiling, and neither moves the other.
  const warning =
    options.mode === "intake" || options.mode === "chat"
      ? null
      : setTimeout(() => {
          if (hasPlanBlock(text)) return;
          clockSteered = true;
          session.steer(CLOCK_STEER);
          report("Time is nearly spent — writing the card", null);
        }, clockSteerDelay(options.timeoutMs));
  // Near the end a turn that still has no block is stopped the way the budget
  // stops one, and asked for the block without tools. The time it takes comes
  // out of the deadline: the person is waiting on the deadline, not after it.
  const stop = setTimeout(() => {
    if (options.mode === "chat") return;
    if (hasPlanBlock(text) || stopped || wrapped) return;
    clockStopped = true;
    session.interrupt();
    report("Time is up — writing the card from what was read", null);
  }, clockStopDelay(options.timeoutMs));

  try {
    for await (const event of session.events) {
      if (event.type === "text") {
        spoken();
        text += event.text;
        options.onText?.(event.text);
      } else if (event.type === "tool_start") {
        spoken();
        toolCalls += 1;
        actionOutput = "";
        actions = startAction(actions, {
          tool: event.tool,
          label: event.label,
          detail: actionDetail(event.tool, event.args),
        });
        report(event.label, event.tool);

        if (options.mode === "intake") {
          session.abort();
          throw new OrchestratorError("output", "the intake attempted a tool call");
        }
        if (options.mode !== "chat" && budget > 0 && !steered && toolCalls >= budget) {
          steered = true;
          session.steer(BUDGET_STEER);
          report("Budget spent — writing the card", null);
        } else if (
          options.mode !== "chat" &&
          budget > 0 &&
          !stopped &&
          toolCalls > budget + BUDGET_OVERTUN
        ) {
          stopped = true;
          session.interrupt();
          report("Stopping the turn", null);
        }
      } else if (event.type === "tool_output") {
        actionOutput = (actionOutput + event.text).slice(-4000);
      } else if (event.type === "tool_end") {
        if (event.isError) toolErrors += 1;
        actions = finishAction(actions, {
          isError: event.isError,
          output: actionOutput,
        });
        actionOutput = "";
        report("Thinking", null);
      } else if (event.type === "settled") {
        if ((stopped || clockStopped) && !wrapped && !hasPlanBlock(text)) {
          wrapped = true;
          report("Writing the card", null);
          session.prompt(clockStopped ? CLOCK_WRAPUP : BUDGET_WRAPUP);
        } else {
          session.close();
        }
      } else if (event.type === "exit") {
        exitCode = event.code;
        exitStderr = event.stderr;
      }
    }
  } finally {
    clearTimeout(timer);
    clearTimeout(stop);
    if (warning) clearTimeout(warning);
    options.onStats?.(stats());
  }

  // A card written before the deadline is the turn's answer even if the process
  // was still going when the clock ran out: the timeout is only for no card.
  if (timedOut && !hasPlanBlock(text)) {
    throw new OrchestratorError("timeout", "the orchestrator timed out", text || undefined);
  }
  // A provider refusal (402, auth) settles cleanly with no text and exit 0:
  // the session forwards the provider's own words on its error line, and they
  // are the failure — "returned nothing" would only send the person hunting
  // for a bug that is actually a billing or credentials problem.
  const providerError = exitStderr
    .split("\n")
    .find((line) => line.startsWith("error: "))
    ?.slice("error: ".length);
  if (!text.trim() && providerError) {
    throw new OrchestratorError(
      "harness",
      `${options.command ?? "pi"}: ${providerError}`,
      text || undefined,
    );
  }
  if (exitCode !== 0 && !text.trim()) {
    const tail = exitStderr.trim().split("\n").slice(-3).join(" ");
    const command = options.command ?? "pi";
    throw new OrchestratorError(
      "harness",
      command + " exited " + (exitCode ?? "without a code") + (tail ? ": " + tail : ""),
      text || undefined,
    );
  }
  return text;
}

/** Keep the pi factory as the fallback for tests and custom pi-compatible commands. */
async function runHarness(options: HarnessOptions): Promise<string> {
  const request: PlannerRequest = {
    cwd: options.repoRoot,
    systemPrompt: options.systemPrompt,
    prompt: options.prompt,
    id: options.id,
    model: options.model,
    thinking: options.thinking,
    images: options.images,
    timeoutMs: options.timeoutMs,
    noTools: options.mode === "intake",
    mode: options.mode,
  };
  const session = options.planner
    ? options.planner(request)
    : new PiPlannerSession({ ...request, command: options.command });
  return runPlannerSession(session, {
    id: options.id,
    command: options.command,
    systemPrompt: options.systemPrompt,
    prompt: options.prompt,
    budget: options.budget,
    mode: options.mode,
    timeoutMs: options.timeoutMs,
    onStatus: options.onStatus,
    onStats: options.onStats,
    onText: options.onText,
  });
}
/** The dedicated compression pass, isolated from planning so it can fail safely. */
export async function summarizeConversation(options: SummaryOptions): Promise<string> {
  const text = await runHarness({
    repoRoot: options.repoRoot,
    command: options.command ?? process.env.ZELIO_HARNESS ?? "pi",
    planner: options.planner,
    model: options.model,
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

/** Each door has its own doctrine; the chat's is the default. */
function promptFor(mode: PlanMode | undefined): string {
  if (mode === "intake") return NEW_TASK_INTAKE_PROMPT;
  if (mode === "new-task") return NEW_TASK_PROMPT;
  if (mode === "chat") return CHAT_PROMPT;
  return ORCHESTRATOR_PROMPT;
}

export async function runOrchestrator(options: RunOptions): Promise<Plan> {
  const research = options.research ?? [];
  const budget = resolvePlannerBudget(options.mode, options.budget, researchComplete(research));

  const timeoutMs = options.timeoutMs ?? PLANNER_TIMEOUT_MS;
  const text = await runHarness({
    repoRoot: options.repoRoot,
    command: options.command ?? process.env.ZELIO_HARNESS ?? "pi",
    planner: options.planner,
    model: options.model,
    timeoutMs,
    thinking:
      options.thinking ??
      resolveThinkingLevel(process.env.ZELIO_PLANNER_THINKING, "ZELIO_PLANNER_THINKING", "high"),
    // The door decides who you are. A description in the dialog is a different
    // job from a conversation in the panel, and a mode flag on one prompt could
    // not grow one without dragging the other along.
    systemPrompt: promptFor(options.mode),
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
      research,
      timeoutMs,
      options.linkedBoards ?? [],
      options.developer ?? null,
    ),
    images: options.images,
    budget,
    mode: options.mode,
    id: "plan-1",
    onStatus: options.onStatus,
    onStats: options.onStats,
    onText: options.onText,
  });

  if (options.mode === "chat") {
    const reply = chatReply(text);
    if (!reply) throw new OrchestratorError("output", "the orchestrator returned nothing");
    return { reply, questions: [], cards: [] };
  }

  const plan = parsePlan(text);
  return keepKnownSkills(
    keepListedModels(validatePlan(assignIds(plan, options.plan ?? null)), options.developer),
    options.developer,
  );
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
export function chatReply(text: string): string {
  try {
    const plan = parsePlan(text);
    if (plan.reply) return plan.reply;
  } catch {
    // fall through to the stripped prose below
  }
  return text.replace(/```[^\n]*\n[\s\S]*?```/g, "").trim();
}

export function parsePlan(text: string): Plan {
  const blocks = fencedBlocks(text);
  for (const candidate of candidates(text)) {
    const plan = readPlanBody(candidate);
    if (plan) return plan;
  }

  if (blocks.length > 0) throw new OrchestratorError("output", UNREADABLE_PLAN, text);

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
 *
 * A block closes only on a fence that ends its line. A card body that quotes a
 * command as `"…\n```bash\npnpm test\n```"` carries backticks inside a JSON
 * string, and closing on those cut the plan off mid-string: the turn failed as
 * unreadable over a fence the model wrote correctly. Inside a string the next
 * character is never a real newline, so the fence that ends the line is the
 * block's own.
 */
function fencedBlocks(text: string): string[] {
  const blocks: string[] = [];
  const fence = /```[ \t]*([A-Za-z0-9_-]*)[ \t]*\r?\n([\s\S]*?)(?:```(?=[ \t]*(?:\r?\n|$))|$)/g;
  for (const match of text.matchAll(fence)) {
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
  const research = normaliseResearchQuestions(body.research);
  const boards = [
    ...new Set(
      asStrings(body.boards)
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ];
  return {
    reply: typeof body.reply === "string" ? body.reply : "",
    questions: normaliseQuestions(body.questions),
    cards: Array.isArray(body.cards) ? body.cards.map(normaliseCard) : [],
    // Absent when empty, so a plan with no research compares equal to one
    // written before the field existed.
    ...(research.length > 0 ? { research } : {}),
    ...(boards.length > 0 ? { boards } : {}),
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
/** The setup route's own limit on a model id; a longer one is not a model. */
const MAX_MODEL_CHARS = 200;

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

/**
 * A command that rewrites files instead of judging them: a formatter or a lint
 * fixer. It exits 0 on almost any tree, so as a card's check it reports "passed"
 * without proving anything, and a run that obeys the card runs it mid-turn.
 * Its `:check` forms (`pnpm fmt:check`, `oxfmt --check`) are checks and stay.
 */
export function rewritesFiles(command: string): boolean {
  return (
    /\b(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:fmt|format|lint:fix|fix)\b(?!:)/.test(command) ||
    /(?:^|\s)--(?:fix|write)\b/.test(command) ||
    /\b(?:oxfmt|biome\s+format)\b(?![^|;&]*--check)/.test(command) ||
    /\bprettier\b(?![^|;&]*--check)/.test(command)
  );
}

/**
 * A card's verify list as the board will run it: no file rewriters, and none of
 * the In Progress workflow's own checks, which the board runs after every turn
 * anyway. A check listed twice is a check reported twice.
 */
export function cardVerify(
  verify: DraftCard["verify"],
  workflowCommands: readonly string[] = [],
): DraftCard["verify"] {
  const workflow = new Set(workflowCommands.map((command) => command.trim()));
  return (verify ?? []).filter(
    (check) => !rewritesFiles(check.command) && !workflow.has(check.command.trim()),
  );
}

export function normaliseCard(card: Partial<DraftCard>): DraftCard {
  const thinking = parseThinkingLevel(typeof card.thinking === "string" ? card.thinking : null);
  const board = typeof card.board === "string" ? card.board.trim() : "";
  const model = typeof card.model === "string" ? card.model.trim().slice(0, MAX_MODEL_CHARS) : "";
  const skills = normaliseCardSkills(card.skills);
  const dependsOn = asStrings(card.depends_on)
    .map((id) => id.trim())
    .filter(Boolean);
  return {
    // Empty here is normal: the server hands out ids, the model only echoes them.
    id: String(card.id ?? "").trim(),
    title: String(card.title ?? "").trim(),
    goal: String(card.goal ?? "").trim(),
    out_of_scope: String(card.out_of_scope ?? "").trim(),
    acceptance: String(card.acceptance ?? "").trim(),
    likely_files: asStrings(card.likely_files),
    verify: cardVerify(normaliseVerify(card.verify)),
    context: asStrings(card.context)
      .map((line) => clipContext(line, MAX_CONTEXT_CHARS))
      .filter(Boolean)
      .slice(0, MAX_CARD_CONTEXT),
    ...(typeof card.plan === "string" && card.plan.trim()
      ? { plan: card.plan.trim().slice(0, 12000) }
      : {}),
    rationale: String(card.rationale ?? "").trim(),
    ...(dependsOn.length > 0 ? { depends_on: dependsOn } : {}),
    assumed: asStrings(card.assumed),
    decided: asStrings(card.decided),
    ...(thinking ? { thinking } : {}),
    ...(model ? { model } : {}),
    ...(typeof card.developer_harness === "string" && card.developer_harness.trim()
      ? { developer_harness: card.developer_harness.trim() }
      : {}),
    ...(skills.length > 0 ? { skills } : {}),
    // Kept as written; the server drops a card whose board the person did not include.
    ...(board ? { board } : {}),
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
