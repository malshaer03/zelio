import type { PlanAnswer, PlanningQuestion } from "../../orchestrator/types.js";

/** What the panel sends when the person has no preference: one honest sentence. */
export const SKIP_ANSWER = "no preference — use your judgement";

export interface AnswerPayload {
  text: string;
  answers: PlanAnswer[];
}

/**
 * Several questions, one turn. The message is spelled out rather than left as
 * ids, because it is what the transcript will show six weeks later, when the
 * questions themselves are long gone.
 */
export function answerPayload(
  questions: PlanningQuestion[],
  chosen: Record<string, string | undefined>,
): AnswerPayload {
  const answers: PlanAnswer[] = [];
  const lines: string[] = [];

  for (const question of questions) {
    const option = question.options.find((item) => item.id === chosen[question.id]);
    if (!option) continue;
    answers.push({ questionId: question.id, optionId: option.id });
    lines.push(`${question.text} → ${option.label}`);
  }

  return { text: lines.length > 0 ? lines.join("\n") : SKIP_ANSWER, answers };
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
