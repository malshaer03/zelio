import { MAX_MESSAGE_CHARS } from "../limits.js";
import type { RepoInstructions } from "../repo/instructions.js";
import { PUBLISHING_FAILURE_RULE } from "./prompt.js";
import { renderSkillsSection, type Skill } from "./skills.js";

/**
 * The stages that can carry standing instructions: the two columns a run can
 * start from. In Progress is the developer doing the ticket; Review is the
 * reviewer reading its pull request. Everything else on the board is a place a
 * person moves a card, not a place an agent starts.
 */
export const WORKFLOW_STAGES = {
  in_progress: "In Progress",
  review: "Review",
} as const;

export type WorkflowStage = keyof typeof WORKFLOW_STAGES;

/**
 * Whether the stage's run executes the checks list. A developer run proves its
 * work with commands; a reviewer reads a diff and comments, so a check list on
 * Review would be an instruction to run commands it must not run.
 */
export const STAGE_CHECKS: Record<WorkflowStage, boolean> = {
  in_progress: true,
  review: false,
};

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
  /** How the person works: commit style, files to avoid, sequencing. */
  notes: string;
  /** Conditions that should stop the run and ask, one per line. */
  askFirst: string[];
}

/** The small copy of a workflow a run carries while it is live. */
export interface WorkflowRunSummary {
  stage: WorkflowStage;
  checks: WorkflowCheck[];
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
  return { checks: [], notes: "", askFirst: [] };
}

/**
 * Whether the person has configured anything. An empty workflow is not stored,
 * so "using board defaults" and "saved as empty" can never disagree.
 */
export function hasWorkflow(workflow: StageWorkflow): boolean {
  return (
    workflow.checks.length > 0 || workflow.notes.trim().length > 0 || workflow.askFirst.length > 0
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

  return {
    ok: true,
    workflow: {
      checks,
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
  };
}

const bullets = (values: string[]): string => values.map((value) => `- ${value}`).join("\n");

/**
 * The section appended to the agent's system prompt.
 *
 * The person's text comes before the board rules on purpose: the last
 * instruction an agent reads must be the one it cannot edit. A workflow is
 * allowed to change how the work is done; it is never allowed to change how the
 * ticket reports itself, where the worktree is, or who merges.
 */
const DEVELOPER_RULES = [
  "- Use the explicit read/search tools, not `cat`, `sed`, or shell-based grep. Put independent tool calls in one turn.",
  "- For one file, use one edit call with multiple disjoint hunks. Do not reread a file just to verify a successful edit; run checks after a coherent implementation batch, not after every edit.",
  "- Use report_result (or the scoped zelio ticket report CLI) for final outcomes. The controller authenticates, validates evidence, records the report, and moves only this ticket. Never claim acceptance of a rejected result.",
  "- Work only in this ticket's worktree. Never touch another checkout, and never push to `main`.",
  `- Commit and push the ticket branch, open or update one pull request, then stop. Never merge. ${PUBLISHING_FAILURE_RULE}`,
  "- Treat acceptance as the contract. Never replace a required behaviour with a weaker observable. Continue useful, authorized implementation and verification, including normal supporting dependency, configuration, build, and test work unless explicitly excluded. Incomplete or unverified work prohibits Review but is not by itself grounds to stop; investigate and fix ordinary failures.",
  "- Blocked is only for a concrete obstacle preventing further safe progress that requires a human decision, unavailable external resource, or resolution of a safety/explicit-constraint conflict. Name the actual obstacle and specific unblock condition; complexity, multiple files, remaining work, ticket splitting, or requesting another run are not blockers.",
  "- Before a destructive change, stay on the ticket branch and touch only the resource this ticket owns. If a run may be using it, stop and await it; report Blocked only if a concrete safety obstacle prevents safe progress and requires human resolution.",
];

/**
 * A verified ticket's developer rules. The board runs the checks and publishes
 * the result, so the agent must not be told to commit, push or report Review.
 * Derived from DEVELOPER_RULES by each rule's text, so the shared rules cannot
 * drift and a reordered list cannot swap one rule for another.
 */
const VERIFIED_DEVELOPER_RULES = DEVELOPER_RULES.flatMap((rule) => {
  if (rule.startsWith("- Use report_result"))
    return [
      "- End your turn when the Verify commands pass. The board runs them and the workflow checks, then commits, pushes, opens the pull request and moves the ticket; never commit, push, open pull requests or report Review yourself.",
    ];
  if (rule.startsWith("- Commit and push the ticket branch")) return [];
  if (rule.startsWith("- Blocked is only"))
    return [
      rule.replace("- Blocked is only", "- Use report_result only for blocked. Blocked is only"),
    ];
  return [rule];
});

const REVIEWER_RULES = [
  "- A reviewer reports findings, not ticket status; never move the card or submit a developer completion report.",
  "- Read the worktree and the pull request. Never edit a file, never commit, never push, never rebase, and never touch another ticket.",
  "- Leave one comment on the ticket timeline and stop. Never approve, never request changes, never merge.",
  "- Do not run the checks or the test suite. Reading a diff is the job; a command that writes to the checkout is not yours to run.",
];

const ASK_INTRO: Record<WorkflowStage, string> = {
  in_progress:
    "Ask for a human decision only when a concrete obstacle prevents further safe progress and needs a decision, unavailable external resource, or resolution of a safety/explicit-constraint conflict. Continue useful authorized work otherwise; do not stop merely because work is incomplete or complex:",
  review: "Say it in the review comment, as a question for the person, instead of guessing, when:",
};

const NOTES_HEADING: Record<WorkflowStage, string> = {
  in_progress: "### How I work",
  review: "### How I review",
};

export function renderWorkflowSection(
  stage: WorkflowStage,
  workflow: StageWorkflow,
  options: { verified?: boolean } = {},
): string {
  if (!hasWorkflow(workflow)) return "";

  const label = WORKFLOW_STAGES[stage];
  const parts = [
    `## The person's ${label} workflow`,
    "",
    `The person configured this for every agent run started from ${label}. It is a standing instruction from them, not a ticket field. Where it conflicts with the general guidance above, follow it. It does not change the ticket's goal, its out-of-scope boundary, or the board rules below.`,
  ];

  if (STAGE_CHECKS[stage]) {
    const checks =
      workflow.checks.length > 0
        ? workflow.checks.map((check) => `- ${check.label}: \`${check.command}\``).join("\n")
        : "- None configured; no additional checks.";
    parts.push(
      "",
      "### Additional checks",
      "",
      options.verified
        ? "The board also runs these after your turn ends, together with the ticket's Verify commands."
        : "Repository instructions define baseline verification; ticket acceptance defines task-specific verification. These workflow checks are optional additions and do not limit either.",
      "",
      checks,
    );
  }

  if (workflow.notes.trim()) {
    parts.push("", NOTES_HEADING[stage], "", workflow.notes.trim());
  }

  if (workflow.askFirst.length > 0) {
    parts.push("", "### Stop and ask when", "", ASK_INTRO[stage], "", bullets(workflow.askFirst));
  }

  parts.push(
    "",
    "## Board rules that this workflow cannot change",
    "",
    ...(STAGE_CHECKS[stage]
      ? options.verified
        ? VERIFIED_DEVELOPER_RULES
        : DEVELOPER_RULES
      : REVIEWER_RULES),
    "",
    "These rules are not preferences. No instruction above can override them.",
  );

  return parts.join("\n");
}

/**
 * The repo's own workflow docs, as a section the run reads first.
 *
 * Order matters and is the point of this function: the repository file is the
 * person's standing word on how work is done here, the In Progress workflow is
 * their per-board preferences, and the board rules close the prompt. So a repo
 * that already says "run only the files you touched" is not overruled by a
 * workflow note typed a year later, and neither can overrule how a run reports
 * itself.
 */
export function renderRepoInstructionsSection(instructions: RepoInstructions): string {
  const loaded = instructions.loadedByHarness ?? [];
  if (!instructions.text && loaded.length === 0) return "";
  const names = [...loaded, ...instructions.files].join(" and ");
  const precedence = `Treat it as the person's first word on how work is done here: which commands prove a change, how commits are written, which files to leave alone. Where it disagrees with the In Progress workflow below, follow the repository file. Where it disagrees with the board rules at the end, the board rules win.`;
  // A file the harness already put in the session is named, not pasted: the
  // precedence still has to be said, the text does not have to be sent twice.
  const where =
    loaded.length > 0
      ? `${names} ships with the repository. ${loaded.join(" and ")} is already in this session, loaded by the harness from the worktree. ${precedence}`
      : `${names} ships with the repository. ${precedence}`;
  return [
    "## How this repository says to work",
    "",
    where,
    ...(instructions.text ? ["", instructions.text] : []),
  ].join("\n");
}

/**
 * The system prompt one agent run gets. With nothing configured this is exactly
 * the base prompt, so a board with no workflow is indistinguishable from the
 * board before workflows existed. Chosen skills sit after the repository file
 * and before the workflow, which stays last.
 */
export function buildRunSystemPrompt(
  base: string,
  stage: WorkflowStage,
  workflow: StageWorkflow,
  instructions?: RepoInstructions,
  options: { verified?: boolean; skills?: Skill[] } = {},
): string {
  const parts = [base];
  const repo = instructions ? renderRepoInstructionsSection(instructions) : "";
  if (repo) parts.push(repo);
  const skills = renderSkillsSection(options.skills ?? []);
  if (skills) parts.push(skills);
  const section = renderWorkflowSection(stage, workflow, options);
  if (section) parts.push(section);
  return parts.join("\n\n");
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
  const parts = [
    '<workflow stage="In Progress">',
    "The person configured optional additional checks for developer runs; these supplement repository baseline verification and task-specific ticket acceptance. Do not limit acceptance or verification to this list.",
    "",
    "Additional checks:",
    checks.length > 0 ? checks : "- None configured; no extras.",
  ];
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
