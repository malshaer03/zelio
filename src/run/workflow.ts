import { MAX_MESSAGE_CHARS } from "../limits.js";

/**
 * The stages that can carry standing instructions. Only In Progress does today:
 * it is the column a developer run starts from. Review is not here yet because
 * a reviewer run is a read-only second pass, and a setting that quietly does
 * nothing on four columns is worse than no setting.
 */
export const WORKFLOW_STAGES = {
  in_progress: "In Progress",
} as const;

export type WorkflowStage = keyof typeof WORKFLOW_STAGES;

export function isWorkflowStage(value: string): value is WorkflowStage {
  return Object.hasOwn(WORKFLOW_STAGES, value);
}

/** One command the person says counts as done. */
export interface WorkflowCheck {
  /** Short name the person will see on the card: "unit", "types". */
  label: string;
  /** The command itself, run from the ticket worktree. */
  command: string;
}

/**
 * A stage's standing instructions. This is config, not a card field: it is read
 * when a run starts and never edited in place on a ticket.
 */
export interface StageWorkflow {
  checks: WorkflowCheck[];
  /** Whether a check named by the ticket is also run. Off makes this list the allowlist. */
  allowTicketChecks: boolean;
  /** How the person works: commit style, files to avoid, sequencing. */
  notes: string;
  /** Conditions that should stop the run and ask, one per line. */
  askFirst: string[];
}

/** The small copy of a workflow a run carries while it is live. */
export interface WorkflowRunSummary {
  stage: WorkflowStage;
  checks: WorkflowCheck[];
  allowTicketChecks: boolean;
}

export const WORKFLOW_LIMITS = {
  checks: 12,
  checkLabel: 60,
  checkCommand: 300,
  notes: MAX_MESSAGE_CHARS,
  askFirst: 10,
  askLine: 300,
} as const;

/** A fresh empty value, so a caller can edit one without touching another. */
export function emptyWorkflow(): StageWorkflow {
  return { checks: [], allowTicketChecks: true, notes: "", askFirst: [] };
}

/**
 * Whether the person has configured anything. An empty workflow is not stored,
 * so "using board defaults" and "saved as empty" can never disagree.
 */
export function hasWorkflow(workflow: StageWorkflow): boolean {
  return (
    workflow.checks.length > 0 ||
    workflow.notes.trim().length > 0 ||
    workflow.askFirst.length > 0 ||
    !workflow.allowTicketChecks
  );
}

export type WorkflowResult = { ok: true; workflow: StageWorkflow } | { ok: false; error: string };

/**
 * What the server accepts, in one place. The client uses the same limits, and
 * the server still decides: a form is a convenience, never a guarantee.
 */
export function normaliseWorkflow(input: unknown): WorkflowResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "workflow must be an object" };
  }
  const body = input as Record<string, unknown>;

  if (!Array.isArray(body.checks)) return { ok: false, error: "checks must be an array" };
  if (body.checks.length > WORKFLOW_LIMITS.checks) {
    return { ok: false, error: `at most ${WORKFLOW_LIMITS.checks} checks` };
  }

  const checks: WorkflowCheck[] = [];
  for (const raw of body.checks) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: "each check needs a label and a command" };
    }
    const check = raw as Record<string, unknown>;
    const label = typeof check.label === "string" ? check.label.trim() : "";
    const command = typeof check.command === "string" ? check.command.trim() : "";
    if (!label || !command) {
      return { ok: false, error: "each check needs a label and a command" };
    }
    if (label.length > WORKFLOW_LIMITS.checkLabel) {
      return { ok: false, error: `check names are limited to ${WORKFLOW_LIMITS.checkLabel}` };
    }
    if (command.length > WORKFLOW_LIMITS.checkCommand) {
      return { ok: false, error: `commands are limited to ${WORKFLOW_LIMITS.checkCommand}` };
    }
    checks.push({ label, command });
  }

  if (body.notes !== undefined && typeof body.notes !== "string") {
    return { ok: false, error: "notes must be a string" };
  }
  const notes = (body.notes ?? "").toString().trim();
  if (notes.length > WORKFLOW_LIMITS.notes) {
    return { ok: false, error: `notes are limited to ${WORKFLOW_LIMITS.notes}` };
  }

  if (body.askFirst !== undefined && !Array.isArray(body.askFirst)) {
    return { ok: false, error: "askFirst must be an array" };
  }
  const rawAsk = Array.isArray(body.askFirst) ? body.askFirst : [];
  if (rawAsk.length > WORKFLOW_LIMITS.askFirst) {
    return { ok: false, error: `at most ${WORKFLOW_LIMITS.askFirst} stop-and-ask conditions` };
  }
  const askFirst: string[] = [];
  for (const line of rawAsk) {
    if (typeof line !== "string") return { ok: false, error: "each condition must be a string" };
    const text = line.trim();
    if (!text) continue;
    if (text.length > WORKFLOW_LIMITS.askLine) {
      return { ok: false, error: `conditions are limited to ${WORKFLOW_LIMITS.askLine}` };
    }
    askFirst.push(text);
  }

  if (body.allowTicketChecks !== undefined && typeof body.allowTicketChecks !== "boolean") {
    return { ok: false, error: "allowTicketChecks must be true or false" };
  }

  return {
    ok: true,
    workflow: {
      checks,
      allowTicketChecks: body.allowTicketChecks !== false,
      notes,
      askFirst,
    },
  };
}

/** What a run carries in memory and shows on the card. */
export function workflowSummary(stage: WorkflowStage, workflow: StageWorkflow): WorkflowRunSummary {
  return {
    stage,
    checks: workflow.checks.map((check) => ({ ...check })),
    allowTicketChecks: workflow.allowTicketChecks,
  };
}

const bullets = (values: string[]): string => values.map((value) => `- ${value}`).join("\n");

/**
 * First words that make a line a command rather than prose. Deliberately a
 * short, boring list: the point is to notice the commands a person actually
 * types in notes (`pnpm test:changed`), not to parse a shell.
 */
const COMMAND_RUNNERS = new Set([
  "pnpm",
  "npm",
  "npx",
  "yarn",
  "bun",
  "bunx",
  "node",
  "deno",
  "cargo",
  "python",
  "python3",
  "pip",
  "pytest",
  "vitest",
  "jest",
  "tsc",
  "eslint",
  "prettier",
  "biome",
  "ruff",
  "mypy",
  "playwright",
  "turbo",
  "make",
]);

const RUNNER_PATTERN = new RegExp(`\\b(?:${[...COMMAND_RUNNERS].join("|")})\\b`, "i");

/** A line that says not to run something is not a command the run must run. */
const NEGATED_LINE = /^\s*(?:do not|don't|never|avoid)\b/i;

const normaliseCommand = (value: string): string => value.replace(/\s+/g, " ").trim().toLowerCase();

/** Strips markdown noise and trailing punctuation from a candidate command. */
function commandCandidate(raw: string): string {
  const cleaned = raw
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/\*\*/g, "")
    .trim()
    .replace(/[.,;:!?]+$/, "")
    .trim();
  if (!cleaned) return "";
  const tokens = cleaned.split(/\s+/);
  // `CHROMIUM_BIN=/path pnpm verify:ui` is still a pnpm command.
  while (tokens[0] && /^[\w.-]+=\S*$/.test(tokens[0])) tokens.shift();
  if (!tokens[0] || !COMMAND_RUNNERS.has(tokens[0].toLowerCase())) return "";
  return tokens.join(" ");
}

/**
 * Commands the person wrote in their notes. Inline code is taken literally;
 * a bare line counts from its first runner word onward, so trailing prose is
 * harmless when the result is compared to a configured command.
 */
function notedCommands(notes: string): string[] {
  const found = new Set<string>();
  for (const line of notes.split(/\r?\n/)) {
    if (!line.trim() || NEGATED_LINE.test(line)) continue;
    const spans = line.match(/`[^`\n]+`/g) ?? [];
    if (spans.length > 0) {
      for (const span of spans) {
        const command = commandCandidate(span.slice(1, -1));
        if (command) found.add(command);
      }
      continue;
    }
    // A bare line can hold two commands: "Run pnpm a. Then pnpm b."
    for (const sentence of line.split(/[.;!?]\s+/)) {
      if (NEGATED_LINE.test(sentence)) continue;
      const match = RUNNER_PATTERN.exec(sentence);
      if (!match) continue;
      const command = commandCandidate(sentence.slice(match.index));
      if (command) found.add(command);
    }
  }
  return [...found];
}

/** Whether a configured check already covers the command a note names. */
function checkCovers(command: string, checks: WorkflowCheck[]): boolean {
  const noted = normaliseCommand(command);
  return checks.some((check) => {
    const configured = normaliseCommand(check.command);
    // The note may be a sentence around the command, or narrower than it.
    return noted === configured || noted.includes(configured) || configured.includes(noted);
  });
}

/**
 * A workflow says done twice and the two copies disagree: the notes name a
 * command no check covers, or ticket checks are allowed while no check is
 * configured at all. Both prompt surfaces have to say so out loud.
 */
interface CheckConflict {
  /** Noted commands that no configured check covers. */
  noted: string[];
  /** The workflow configures no checks at all. */
  empty: boolean;
}

function findCheckConflict(workflow: StageWorkflow): CheckConflict | null {
  const empty = workflow.checks.length === 0;
  const noted = notedCommands(workflow.notes).filter(
    (command) => !checkCovers(command, workflow.checks),
  );
  if (noted.length > 0) return { noted, empty };
  if (empty && workflow.allowTicketChecks) return { noted, empty };
  return null;
}

const commandList = (commands: string[]): string =>
  commands.map((command) => `\`${command}\``).join(", ");

/** The run prompt's single conflict-and-resolution line. */
function runConflictLine(conflict: CheckConflict, allowTicketChecks: boolean): string {
  const parts: string[] = [];
  if (conflict.empty) {
    parts.push(
      allowTicketChecks
        ? "No configured check defines done; ticket acceptance may name focused checks."
        : "No configured check defines done, so ticket acceptance must not require checks.",
    );
  } else {
    parts.push(`The notes name ${commandList(conflict.noted)}, which no configured check covers.`);
    if (!allowTicketChecks) parts.push("Ticket acceptance must use only the configured checks.");
  }
  if (conflict.noted.length > 0) {
    parts.push(
      "Workflow-noted commands still run when applicable and are recorded as workflow-required; follow the applicable one and do not treat it as ticket acceptance.",
    );
  } else {
    parts.push(
      "Workflow-noted commands still run when applicable and are recorded as workflow-required.",
    );
  }
  return `**Conflict and resolution:** ${parts.join(" ")}`;
}

/** The planner's single conflict line. The planner can only flag, not run. */
function briefConflictLine(conflict: CheckConflict, allowTicketChecks: boolean): string {
  const parts: string[] = [];
  if (conflict.empty) {
    parts.push(
      allowTicketChecks
        ? "No configured check defines done; ticket acceptance may name focused checks."
        : "No configured check defines done, so ticket acceptance must not require checks.",
    );
  } else {
    parts.push(`The notes name ${commandList(conflict.noted)}, which no configured check covers.`);
    if (!allowTicketChecks) parts.push("Ticket acceptance must use only the configured checks.");
  }
  parts.push(
    conflict.noted.length > 0
      ? "Workflow-noted commands still run when applicable and are recorded as workflow-required."
      : "Workflow-noted commands still run when applicable.",
  );
  parts.push(
    "Flag the conflict in `assumed`; do not add the workflow-noted command to ticket acceptance.",
  );
  return `**Conflict:** ${parts.join(" ")}`;
}

/**
 * The section appended to the agent's system prompt.
 *
 * The person's text comes before the board rules on purpose: the last
 * instruction an agent reads must be the one it cannot edit. A workflow is
 * allowed to change how the work is done; it is never allowed to change how the
 * ticket reports itself, where the worktree is, or who merges.
 */
export function renderWorkflowSection(stage: WorkflowStage, workflow: StageWorkflow): string {
  if (!hasWorkflow(workflow)) return "";

  const label = WORKFLOW_STAGES[stage];
  const checks =
    workflow.checks.length > 0
      ? workflow.checks.map((check) => `- ${check.label}: \`${check.command}\``).join("\n")
      : "- None configured.";

  const checkRule = workflow.allowTicketChecks
    ? "If the ticket names a check that is not in this list, run that too."
    : [
        "Run only the checks in this list. If the ticket names a check outside it, do not run it.",
        'Post a `decision` comment that begins with "Skipped", names the check, and says it is not in this workflow. That comment is how the person sees the difference at review.',
      ].join(" ");

  const conflict = findCheckConflict(workflow);

  const parts = [
    `## The person's ${label} workflow`,
    "",
    `The person configured this for every agent run started from ${label}. It is a standing instruction from them, not a ticket field. Where it conflicts with the general guidance above, follow it. It does not change the ticket's goal, its out-of-scope boundary, or the board rules below.`,
    "",
    "### Checks that count as done",
    "",
    checks,
    "",
    checkRule,
  ];

  if (conflict) parts.push("", runConflictLine(conflict, workflow.allowTicketChecks));

  if (workflow.notes.trim()) {
    parts.push("", "### How I work", "", workflow.notes.trim());
  }

  if (workflow.askFirst.length > 0) {
    parts.push(
      "",
      "### Stop and ask when",
      "",
      "Report the ticket blocked with a reason and an unblock condition, rather than guessing, when:",
      "",
      bullets(workflow.askFirst),
    );
  }

  parts.push(
    "",
    "## Board rules that this workflow cannot change",
    "",
    "- Report a status only by POSTing to `$ZELIO_STATUS_URL` with the ticket token. Never claim a status you did not send.",
    "- Work only in this ticket's worktree. Never touch another checkout, and never push to `main`.",
    "- Commit and push the ticket branch, open or update one pull request, then stop. Never merge.",
    "",
    "These rules are not preferences. No instruction above can override them.",
  );

  return parts.join("\n");
}

/**
 * The system prompt one agent run gets. With nothing configured this is exactly
 * the base prompt, so a board with no workflow is indistinguishable from the
 * board before workflows existed.
 */
export function buildRunSystemPrompt(
  base: string,
  stage: WorkflowStage,
  workflow: StageWorkflow,
): string {
  const section = renderWorkflowSection(stage, workflow);
  return section ? `${base}\n\n${section}` : base;
}

/**
 * What the planner is told before it drafts. It gets the checks and the honest
 * constraints, not the safety doctrine: the planner is read-only, and its job
 * is to write acceptance criteria the developer run can actually satisfy.
 */
export function renderWorkflowBrief(workflow: StageWorkflow): string {
  if (!hasWorkflow(workflow)) return "";

  const checks =
    workflow.checks.length > 0
      ? workflow.checks.map((check) => `- ${check.label}: \`${check.command}\``).join("\n")
      : "- None configured.";
  const rule = workflow.allowTicketChecks
    ? "You may include a check outside this list when the ticket needs it."
    : "Acceptance must use only these commands. Do not ask for a check outside this list.";

  const conflict = findCheckConflict(workflow);

  const parts = [
    `<workflow stage="In Progress" ticket-checks="${workflow.allowTicketChecks ? "allowed" : "not-allowed"}">`,
    "The person configured how developer runs work in this repo.",
    "",
    "Checks that count as done:",
    checks,
    rule,
  ];
  if (conflict) parts.push(briefConflictLine(conflict, workflow.allowTicketChecks));
  if (workflow.notes.trim()) {
    const notes = workflow.notes.trim();
    parts.push("", "How they work:", notes.length > 600 ? `${notes.slice(0, 599)}…` : notes);
  }
  if (workflow.askFirst.length > 0) {
    parts.push("", "They stop the run and ask when:", bullets(workflow.askFirst));
  }
  parts.push("</workflow>");
  return parts.join("\n");
}
