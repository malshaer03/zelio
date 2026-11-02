import type { PlanAnswer, PlanningQuestion } from "../../orchestrator/types.js";

/** What the panel sends when the person has no preference: one honest sentence. */
export const SKIP_ANSWER = "no preference — use your judgement";

export interface AnswerPayload {
  text: string;
  answers: PlanAnswer[];
}

/**
 * One answer, however it was given: an option the person clicked, or words they
 * typed when nothing on offer fitted. The wizard offers both for every
 * question, so the two are one shape rather than two paths.
 */
export interface PlanPick {
  optionId?: string;
  text?: string;
}

/**
 * Several questions, one turn. The message is spelled out rather than left as
 * ids, because it is what the transcript will show six weeks later, when the
 * questions themselves are long gone.
 */
export function picksPayload(
  questions: PlanningQuestion[],
  picks: Record<string, PlanPick | undefined>,
): AnswerPayload {
  const answers: PlanAnswer[] = [];
  const lines: string[] = [];

  for (const question of questions) {
    const pick = picks[question.id];
    if (!pick) continue;
    const option = question.options.find((item) => item.id === pick.optionId);
    const typed = pick.text?.trim();
    // A clicked option wins over stale typing, and an option that is no longer
    // on the card is not an answer: the question may have been re-asked.
    const label = option?.label ?? (typed || undefined);
    if (!label) continue;
    answers.push({
      questionId: question.id,
      ...(option ? { optionId: option.id } : { text: label }),
    });
    lines.push(`${question.text} → ${label}`);
  }

  return { text: lines.length > 0 ? lines.join("\n") : SKIP_ANSWER, answers };
}

/** The panel's shape: one clicked option per question, and no typing. */
export function answerPayload(
  questions: PlanningQuestion[],
  chosen: Record<string, string | undefined>,
): AnswerPayload {
  const picks: Record<string, PlanPick> = {};
  for (const [questionId, optionId] of Object.entries(chosen)) {
    if (optionId) picks[questionId] = { optionId };
  }
  return picksPayload(questions, picks);
}

/**
 * A keystroke belongs to whatever has focus. `n` is only a shortcut when
 * nothing is being typed into, or it is a way to lose a sentence.
 */
export function isTextEntry(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown };
  if (element.isContentEditable === true) return true;
  const tag = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}
