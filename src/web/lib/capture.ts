import type { PlanAnswer, PlanningQuestion } from "../../orchestrator/types.js";
import { MAX_IMAGE_BYTES } from "../../limits.js";

/** What the picker and the drop handler accept; the server sniffs the bytes too. */
export const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";

export interface ImagePick {
  files: File[];
  /** The first thing that was refused, said once rather than per file. */
  error: string | null;
}

/**
 * The screenshot half of a paste, a drop or a picker. The board takes images
 * only, room is however many slots the strip has left, and the cap is the same
 * number the upload route enforces so the picker cannot promise what it refuses.
 */
export function pickImages(files: readonly File[], room: number): ImagePick {
  const accepted: File[] = [];
  let error: string | null = null;

  for (const file of files) {
    if (!IMAGE_ACCEPT.split(",").includes(file.type)) {
      error ??= "only screenshots and images can be attached";
      continue;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      const limit = Math.round(MAX_IMAGE_BYTES / (1024 * 1024));
      error ??= `that image is over ${limit} MB`;
      continue;
    }
    if (accepted.length >= room) {
      error ??= room === 0 ? "remove a screenshot to add another" : `up to ${room} at a time`;
      continue;
    }
    accepted.push(file);
  }

  return { files: accepted, error };
}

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
 * Quick's one follow-up: every question is answered with the option the
 * planner recommended, so a person who only typed a sentence still gets a
 * card instead of a questionnaire. A question with no recommendation is left
 * unanswered, exactly as if the person had pressed "not sure".
 */
export function recommendedPicks(questions: PlanningQuestion[]): Record<string, PlanPick> {
  const picks: Record<string, PlanPick> = {};
  for (const question of questions) {
    const option = question.options.find((item) => item.recommended);
    if (option) picks[question.id] = { optionId: option.id };
  }
  return picks;
}

export function recommendedAnswers(questions: PlanningQuestion[]): AnswerPayload {
  return picksPayload(questions, recommendedPicks(questions));
}

/** Named for the shape it returns, matching `answerPayload` beside it. */
export const recommendedPayload = recommendedAnswers;
export const recommendedAnswerPayload = recommendedAnswers;
export const quickAnswers = recommendedAnswers;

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
