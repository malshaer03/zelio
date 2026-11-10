import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Check, NotebookPen, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { MAX_MESSAGE_CHARS } from "../../limits.js";
import { CODING_AGENT_PROMPT, REVIEW_AGENT_PROMPT } from "../../run/prompt.js";
import {
  WORKFLOW_LIMITS,
  STAGE_CHECKS,
  WORKFLOW_STAGES,
  buildRunSystemPrompt,
  emptyWorkflow,
  hasWorkflow,
  type StageWorkflow,
  type WorkflowStage,
} from "../../run/workflow.js";
import { cn } from "../lib/utils";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "./ui/drawer";

const BOARD_RULES = [
  "The ticket reports its own status with the per-ticket token; the agent never claims a status it did not send.",
  "One ticket, one worktree. No other checkout, and never a push to main.",
  "Push the branch, open or update one pull request, then stop. A person merges.",
  "When committed work is complete and verified and only publishing fails, record the failure, branch, commit and retry steps, then report Review.",
];

function askLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, WORKFLOW_LIMITS.askFirst);
}

const check = (label = "", command = "") => ({ label, command });

/**
 * The one editor for a stage's standing instructions. It is a drawer, not a
 * form on the board: the text is config, and changing it should feel like
 * changing a setting rather than editing one card.
 */
export function WorkflowEditor({
  stage,
  workflow,
  saved,
  onSave,
  onClose,
}: {
  stage: WorkflowStage;
  /** What is stored now, so reopening shows the same fields. */
  workflow: StageWorkflow;
  /** Whether the stored value is custom rather than the board default. */
  saved: boolean;
  /** Resolves with what the server stored; the drawer closes after it. */
  onSave: (workflow: StageWorkflow) => Promise<StageWorkflow>;
  onClose: () => void;
}) {
  const label = WORKFLOW_STAGES[stage];
  const [draft, setDraft] = useState<StageWorkflow>(() => ({
    checks: workflow.checks.map((item) => ({ ...item })),
    allowTicketChecks: workflow.allowTicketChecks,
    notes: workflow.notes,
    askFirst: [...workflow.askFirst],
  }));
  const [askText, setAskText] = useState(workflow.askFirst.join("\n"));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runsChecks = STAGE_CHECKS[stage];
  const preview = useMemo(
    () =>
      buildRunSystemPrompt(runsChecks ? CODING_AGENT_PROMPT : REVIEW_AGENT_PROMPT, stage, {
        ...draft,
        askFirst: askLines(askText),
      }),
    [draft, askText, stage, runsChecks],
  );

  const patch = (next: Partial<StageWorkflow>) => setDraft((current) => ({ ...current, ...next }));

  const updateCheck = (index: number, next: Partial<{ label: string; command: string }>) => {
    setDraft((current) => ({
      ...current,
      checks: current.checks.map((item, i) => (i === index ? { ...item, ...next } : item)),
    }));
  };

  const addCheck = () => {
    if (draft.checks.length >= WORKFLOW_LIMITS.checks) return;
    setDraft((current) => ({ ...current, checks: [...current.checks, check()] }));
  };

  const removeCheck = (index: number) => {
    setDraft((current) => ({
      ...current,
      checks: current.checks.filter((_, i) => i !== index),
    }));
  };

  const moveCheck = (index: number, delta: -1 | 1) => {
    setDraft((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.checks.length) return current;
      const checks = [...current.checks];
      const [item] = checks.splice(index, 1);
      if (!item) return current;
      checks.splice(target, 0, item);
      return { ...current, checks };
    });
  };

  const reset = () => {
    setDraft(emptyWorkflow());
    setAskText("");
    setError(null);
  };

  const save = async () => {
    if (saving) return;
    const checks = draft.checks.map((item) => ({
      label: item.label.trim(),
      command: item.command.trim(),
    }));
    if (runsChecks && checks.some((item) => !item.label || !item.command)) {
      setError("Every check needs a name and a command.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSave({ ...draft, checks, notes: draft.notes.trim(), askFirst: askLines(askText) });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not save the workflow");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open
      direction="right"
      handleOnly
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent className="data-[vaul-drawer-direction=right]:w-[600px] data-[vaul-drawer-direction=right]:max-w-[94vw]">
        <div className="flex min-h-0 flex-1 flex-col" data-workflow-editor={stage}>
          <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 pt-4 pb-3">
            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-picked">
              <NotebookPen className="size-4 text-ink-soft" strokeWidth={1.8} />
            </span>
            <div className="min-w-0 flex-1">
              <DrawerTitle className="text-[15px] font-semibold">{label} workflow</DrawerTitle>
              <DrawerDescription className="mt-0.5 text-[12px] leading-snug">
                {runsChecks
                  ? "Standing instructions for every agent run started from this column."
                  : "Standing instructions for every reviewer run on this column."}
              </DrawerDescription>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={`Close ${label} workflow`}
              className="grid size-8 place-items-center rounded-full text-ink-faint hover:bg-picked hover:text-ink"
            >
              <X className="size-4" />
            </button>
          </header>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
            <p className="text-[12.5px] leading-relaxed text-ink-soft">
              {runsChecks
                ? "The ticket still comes from the card. This is where the rules you would otherwise repeat go: which checks count, how you like the work done, and when the agent should stop and ask."
                : "The reviewer still reads the ticket and its pull request. This is where the review habits go: what counts as a bug worth reporting, what to leave alone, and what to ask instead of guessing."}
            </p>

            {runsChecks && (
              <section>
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-[11px] font-bold tracking-[0.08em] text-ink uppercase">
                    Checks
                  </h3>
                  <span className="text-[11px] text-ink-faint">These count as done.</span>
                </div>

                <div className="mt-2 space-y-2">
                  {draft.checks.map((item, index) => (
                    <div key={index} className="flex items-start gap-1.5" data-workflow-check="">
                      <div className="grid min-w-0 flex-1 grid-cols-[120px_1fr] gap-1.5">
                        <input
                          value={item.label}
                          maxLength={WORKFLOW_LIMITS.checkLabel}
                          aria-label={`Check ${index + 1} name`}
                          placeholder="unit"
                          onChange={(event) => updateCheck(index, { label: event.target.value })}
                          className="h-9 w-[120px] rounded-md border border-line bg-canvas px-2.5 text-[12.5px] text-ink outline-none focus:border-line-strong"
                        />
                        <input
                          value={item.command}
                          maxLength={WORKFLOW_LIMITS.checkCommand}
                          aria-label={`Check ${index + 1} command`}
                          placeholder="pnpm exec vitest run"
                          onChange={(event) => updateCheck(index, { command: event.target.value })}
                          className="h-9 w-full min-w-0 rounded-md border border-line bg-canvas px-2.5 font-mono text-[12px] text-ink outline-none focus:border-line-strong"
                        />
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => moveCheck(index, -1)}
                          disabled={index === 0}
                          aria-label={`Move check ${index + 1} up`}
                          className="grid size-8 place-items-center rounded-md text-ink-faint hover:bg-picked hover:text-ink disabled:opacity-25"
                        >
                          <ArrowUp className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveCheck(index, 1)}
                          disabled={index === draft.checks.length - 1}
                          aria-label={`Move check ${index + 1} down`}
                          className="grid size-8 place-items-center rounded-md text-ink-faint hover:bg-picked hover:text-ink disabled:opacity-25"
                        >
                          <ArrowDown className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeCheck(index)}
                          aria-label={`Remove check ${index + 1}`}
                          className="grid size-8 place-items-center rounded-md text-ink-faint hover:bg-danger-soft hover:text-danger-ink"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={addCheck}
                    disabled={draft.checks.length >= WORKFLOW_LIMITS.checks}
                    className="flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-[12.5px] font-medium text-ink-soft hover:bg-muted disabled:opacity-40"
                  >
                    <Plus className="size-3.5" />
                    Add check
                  </button>
                  <span className="text-[11px] text-ink-faint">
                    {draft.checks.length} of {WORKFLOW_LIMITS.checks}
                  </span>
                </div>

                <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-canvas px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={draft.allowTicketChecks}
                    onChange={(event) => patch({ allowTicketChecks: event.target.checked })}
                    className="mt-0.5 size-4 accent-brand"
                  />
                  <span className="min-w-0">
                    <span className="block text-[12.5px] font-medium text-ink">
                      Also run checks named on the ticket
                    </span>
                    <span className="mt-0.5 block text-[11.5px] leading-snug text-ink-faint">
                      Turn this off to make the list the only checks. A ticket that asks for another
                      check gets it skipped, with a note in Activity.
                    </span>
                  </span>
                </label>
              </section>
            )}

            <section>
              <label
                htmlFor="workflow-notes"
                className="text-[11px] font-bold tracking-[0.08em] text-ink uppercase"
              >
                {runsChecks ? "How I work" : "How I review"}
              </label>
              <p className="mt-1 text-[11.5px] leading-snug text-ink-faint">
                {runsChecks
                  ? "Commit style, files to leave alone, the order you like a change made in."
                  : "What counts as a bug, what is a nitpick to skip, and who to mention when it is clean."}
              </p>
              <textarea
                id="workflow-notes"
                value={draft.notes}
                maxLength={MAX_MESSAGE_CHARS}
                rows={4}
                onChange={(event) => patch({ notes: event.target.value })}
                placeholder="Small conventional commits. Follow the existing patterns. Do not add a dependency without asking."
                className="mt-2 w-full resize-none rounded-lg border border-line bg-canvas px-3 py-2 text-[12.5px] leading-relaxed text-ink outline-none focus:border-line-strong"
              />
              <div className="mt-0.5 text-right text-[11px] tabular-nums text-ink-faint">
                {draft.notes.length}/{MAX_MESSAGE_CHARS}
              </div>
            </section>

            <section>
              <label
                htmlFor="workflow-ask"
                className="text-[11px] font-bold tracking-[0.08em] text-ink uppercase"
              >
                Stop and ask when
              </label>
              <p className="mt-1 text-[11.5px] leading-snug text-ink-faint">
                One condition per line. The agent reports Blocked instead of guessing.
              </p>
              <textarea
                id="workflow-ask"
                value={askText}
                rows={3}
                maxLength={WORKFLOW_LIMITS.askLine * WORKFLOW_LIMITS.askFirst}
                onChange={(event) => setAskText(event.target.value)}
                placeholder="A check fails twice. The change needs a new dependency. Scope grows past the acceptance."
                className="mt-2 w-full resize-none rounded-lg border border-line bg-canvas px-3 py-2 text-[12.5px] leading-relaxed text-ink outline-none focus:border-line-strong"
              />
            </section>

            <section className="rounded-xl border border-line bg-sunken p-3">
              <h3 className="text-[11px] font-bold tracking-[0.08em] text-ink uppercase">
                Board rules that always apply
              </h3>
              <ul className="mt-2 space-y-1.5">
                {BOARD_RULES.map((rule) => (
                  <li
                    key={rule}
                    className="flex items-start gap-1.5 text-[11.5px] leading-snug text-ink-soft"
                  >
                    <Check className="mt-0.5 size-3 shrink-0 text-ink-faint" />
                    {rule}
                  </li>
                ))}
              </ul>
              <p className="mt-2 border-t border-line pt-2 text-[11px] text-ink-faint">
                A workflow can change how the work is done. It cannot change these.
              </p>
            </section>

            <details className="rounded-xl border border-line bg-surface">
              <summary className="cursor-pointer px-3 py-2 text-[12px] font-medium text-ink-soft hover:text-ink">
                Preview the instructions the agent receives
              </summary>
              <pre className="max-h-64 overflow-auto border-t border-line bg-canvas px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-ink-soft">
                {preview}
              </pre>
            </details>

            {error && (
              <p className="rounded-md border border-danger-line bg-danger-soft px-2.5 py-2 text-[12.5px] text-danger-ink">
                {error}
              </p>
            )}
          </div>

          <footer className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3">
            <span className="text-[11.5px] text-ink-faint">
              {hasWorkflow(draft)
                ? "Applies to the next run. A running agent keeps the old instructions."
                : "Empty is the board default."}
            </span>
            <button
              type="button"
              onClick={reset}
              disabled={saving || !hasWorkflow(draft)}
              className="ml-auto flex items-center gap-1 rounded-md px-2.5 py-1.5 text-[12.5px] text-ink-soft hover:bg-picked disabled:opacity-30"
            >
              <RotateCcw className="size-3.5" />
              Reset
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-md px-2.5 py-1.5 text-[12.5px] text-ink-soft hover:bg-picked disabled:opacity-30"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className={cn(
                "rounded-md bg-ink px-3 py-1.5 text-[13px] font-medium text-canvas disabled:opacity-30",
              )}
            >
              {saving ? "Saving…" : saved ? "Save changes" : "Save workflow"}
            </button>
          </footer>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
