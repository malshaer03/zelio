import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ImagePlus,
  MessageSquare,
  NotebookPen,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";

import type {
  DraftCard,
  Plan,
  PlanAnswer,
  PlanningQuestion,
  TurnStatus,
} from "../../orchestrator/types.js";
import { MAX_ATTACHMENTS, MAX_MESSAGE_CHARS } from "../../limits.js";
import type { ThinkingLevel } from "../../run/thinking.js";
import { hasWorkflow, type StageWorkflow } from "../../run/workflow.js";
import { checkSpecGaps } from "../lib/api";
import { useBoardMode } from "../lib/board-mode";
import {
  IMAGE_ACCEPT,
  isTextEntry,
  pickImages,
  picksPayload,
  SKIP_ANSWER,
  type PlanPick,
} from "../lib/capture";
import { isCoarsePointer } from "../lib/pointer";
import { cn } from "../lib/utils";
import type { Dictation } from "../lib/voice";
import { modelLabel } from "./model-picker";
import { HARNESS_CHOICE, PlannerPicker } from "./planner-picker";
import { ThinkingSlider, effortLevelsFor } from "./thinking-slider";
import { SpecDocument } from "./spec-document";
import { ActionList, TurnLine } from "./turn-line";
import { VoiceButton } from "./voice-button";

/**
 * Capture is a conversation, not a field.
 *
 * The wizard is the same planner the panel talks to, held in one place: describe
 * the task, answer what the planner cannot decide alone, read the card it wrote,
 * confirm or discard. It stays open because the work is a sequence — closing on
 * Enter was throwing the person back to a board that had nothing on it yet —
 * and because the questions are the part that needs an answer, so they should
 * not arrive somewhere else on the screen.
 *
 * Two rules keep this from becoming a form. The person never types anything the
 * planner could have written (title, goal, scope, criteria all arrive filled
 * in), and everything typed is editable on the last step, because a generated
 * field is a draft until someone confirms it.
 */

/** Two rounds of questions, then the card. A third round is a ticket problem. */
const MAX_ROUNDS = 2;

/**
 * The harnesses the planner selector offers. The server's list is node-only, so
 * the labels are repeated here the way the settings page repeats them.
 */
const PLANNER_HARNESSES = [
  { id: "pi", label: "Pi" },
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude Code" },
  { id: "opencode", label: "OpenCode" },
] as const;

/**
 * One wizard turn. The id is the session the turn landed in — it changes only if
 * the server handed the conversation off, and the next turn follows it.
 */
export interface TaskTurn {
  id: string;
  plan: Plan | null;
}

export type WizardStage = "describe" | "questions" | "review" | "empty";

/**
 * Where the wizard goes after a turn. Kept as a pure function because it is the
 * one piece of wizard state worth a test: every other branch is a rendering.
 *
 * A question left over when the rounds run out is not lost: it stays on the
 * plan, so the panel behind the dialog is still asking it once the wizard closes.
 */
export function nextStage(plan: Plan | null, answered: number): WizardStage {
  if (plan && plan.questions.length > 0 && answered < MAX_ROUNDS) return "questions";
  if (plan && plan.cards.length > 0) return "review";
  return "empty";
}

const message = (cause: unknown, fallback: string): string =>
  cause instanceof Error ? cause.message : fallback;

/**
 * A comment on the whole draft, framed as the request it is. The planner only
 * writes cards on a turn that asks for a draft, so the words say so; the rule
 * that the planner changes only what the last message asks for does the rest.
 */
export function reworkMessage(comment: string): string {
  return `Revise the draft in <draft-plan> with this comment on the whole draft. Change only what the comment asks for, and keep every other card and field as it is. Return the full draft, with any new questions.\n\nComment: ${comment}`;
}

/** The longest comment that still fits in one message once the request is around it. */
export const COMMENT_CHARS = MAX_MESSAGE_CHARS - reworkMessage("").length;

/**
 * A field the person typed by hand survives a rework the planner did not move.
 * If the revision still holds the value the planner wrote before the edit, the
 * edit is what the person last wrote, so it goes back. A field the planner
 * changed is the planner's answer to the comment, and it stays.
 */
const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

export function keepEdits(
  before: DraftCard[],
  edited: DraftCard[],
  revised: DraftCard[],
): DraftCard[] {
  return revised.map((card) => {
    const planned = before.find((item) => item.id === card.id);
    const typed = edited.find((item) => item.id === card.id);
    if (!planned || !typed) return card;
    const kept: DraftCard = { ...card };
    for (const key of Object.keys(typed) as (keyof DraftCard)[]) {
      if (same(card[key], planned[key]) && !same(typed[key], planned[key])) {
        Object.assign(kept, { [key]: typed[key] });
      }
    }
    return kept;
  });
}

export function NewTaskDialog({
  busy,
  status,
  indexing,
  homeRepoName,
  repoOptions,
  workflow,
  defaultThinking = "high",
  plannerModel = "",
  plannerHarness = "pi",
  plannerDefaultHarness = plannerHarness,
  plannerDefaultModel = plannerModel,
  plannerModelsFor = () => [],
  plannerDefaultFor = () => undefined,
  onPlannerHarness,
  onPlannerModel,
  onPlannerThinking,
  run,
  onStart,
  onAnswer,
  onSavePlan,
  onQuestion,
  onConfirm,
  onQuick,
  onDiscard,
  onUpload,
  onForget,
  onClose,
  hidden = false,
  onHide,
  dictation,
}: {
  /** A turn is already in flight, so the wizard must not start a second one. */
  busy: boolean;
  /** What the harness says the turn is doing, from the board snapshot. */
  status: TurnStatus | null;
  /** The repo map is being built: the one slow stretch the harness cannot report. */
  indexing: boolean;
  /** The home repo's name, named on a card that runs there. */
  homeRepoName?: string;
  /** Repositories each draft card can target when this board has no home repo. */
  repoOptions?: string[];
  /** The In Progress workflow the confirmed cards will run under. */
  workflow?: StageWorkflow;
  /** The board's saved planner thinking, used as this capture's starting point. */
  defaultThinking?: ThinkingLevel;
  /** The saved planner model, used as this capture's starting point; empty is the harness default. */
  plannerModel?: string;
  /** The selected planner harness, including a remembered capture choice. */
  plannerHarness?: string;
  /** The board harness, which remains the default for remembered capture choices. */
  plannerDefaultHarness?: string;
  /** The model saved for the board harness, independent of a remembered selection. */
  plannerDefaultModel?: string;
  /** What a harness listed, for the harness the selector is on. */
  plannerModelsFor?: (harness: string) => readonly string[] | undefined;
  /** The model a harness runs when given none, when that can be known. */
  plannerDefaultFor?: (harness: string) => string | undefined;
  /** Told when the selector moves, so the models of that harness get asked for. */
  onPlannerHarness?: (harness: string) => void | Promise<void>;
  onPlannerModel?: (model: string) => void | Promise<void>;
  /** Told when the effort changes, so the board remembers it like the harness and model. */
  onPlannerThinking?: (level: ThinkingLevel) => void | Promise<void>;
  /**
   * What a card's developer run would use unless the card says otherwise, and
   * the models its harness listed. Absent hides the per-card run controls.
   */
  run?: RunDefaults;
  /** One description in; the planner's first turn back, in its own session. */
  onStart: (
    text: string,
    attachments: string[],
    thinking: ThinkingLevel,
    model: string,
    harness?: string,
  ) => Promise<TaskTurn>;
  onAnswer: (
    session: string,
    text: string,
    answers: PlanAnswer[],
    attachments: string[],
    thinking: ThinkingLevel,
    model: string,
    harness?: string,
  ) => Promise<TaskTurn>;
  /**
   * Saves the person's edits to the stored draft. A comment turn runs after it,
   * because the planner reads the stored draft, not what is on the screen.
   */
  onSavePlan?: (session: string, cards: DraftCard[]) => Promise<void>;
  onConfirm: (
    session: string,
    cards: DraftCard[],
    attachments: string[],
    options?: { quick?: boolean; plannerHarness?: string },
  ) => Promise<void>;
  /**
   * Auto hands the card and the raw screenshots to the board and closes the
   * dialog without waiting: uploading, creating and confirming happen after,
   * and a failure is the board's to show, not this dialog's.
   */
  onQuick: (card: DraftCard, screenshots: File[], plannerHarness: string) => void;
  onQuestion?: (turn: TaskTurn) => void;
  onDiscard: (session: string, cards: DraftCard[]) => Promise<void>;
  /** A screenshot, stored by the board; the answer is the path to send back. */
  onUpload: (file: File) => Promise<string>;
  /** Drops screenshots a discarded plan never used. Best effort. */
  onForget?: (paths: string[]) => Promise<void>;
  /** Ends this capture: the host unmounts the dialog, and its state goes with it. */
  onClose: () => void;
  /** Dismissed but kept: still mounted, with everything as the person left it. */
  hidden?: boolean;
  /** Dismisses a dialog that holds something, without ending the capture. */
  onHide: () => void;
  /** Local dictation. Words land in the field; they never start the turn. */
  dictation: Dictation;
}) {
  const [stage, setStage] = useState<WizardStage>("describe");
  const [text, setText] = useState("");
  // Starts from the board's saved planner effort. Picking one here saves it as that
  // board setting (onPlannerThinking), so the next New task and Settings show it.
  const [thinking, setThinking] = useState<ThinkingLevel>(defaultThinking);
  // The planner's model for this capture. Starting it from the saved one means
  // the chip shows what will actually run, not a blank that also means "saved".
  const [model, setModel] = useState(plannerModel);
  // The harness the planner runs on for this capture. It is sent explicitly so
  // a follow-up can change back to the board harness without losing provenance.
  const [harness, setHarness] = useState(plannerHarness);
  const turnHarness = harness;
  const chooseHarness = (next: string) => {
    setHarness(next);
    // A model belongs to one harness: back on the board's, the saved model
    // returns; on any other, the chip shows that harness's default.
    setModel(next === plannerDefaultHarness ? plannerDefaultModel : "");
    saveChoice(onPlannerHarness?.(next));
  };
  /**
   * The conversation these turns belong to. It is not the panel's chat: the
   * questions this wizard asks never show up in the orchestrator transcript,
   * and the panel's draft is never something the wizard half-wrote.
   */
  const [session, setSession] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [cards, setCards] = useState<DraftCard[]>([]);
  const [round, setRound] = useState(0);
  const [at, setAt] = useState(0);
  const [picks, setPicks] = useState<Record<string, PlanPick | undefined>>({});
  const [working, setWorking] = useState(false);
  // Set by Stop and cleared by the next turn: a stopped turn offers only Discard.
  const [stopped, setStopped] = useState(false);
  const [saving, setSaving] = useState(false);
  /**
   * Bumped by Stop. A turn remembers the generation it started in, so a result
   * that lands after Stop is a turn the person gave up on, not a draft to show.
   */
  const generation = useRef(0);
  const exited = useRef(false);
  useEffect(() => {
    exited.current = false;
    return () => {
      exited.current = true;
    };
  }, []);
  // The comment box on the whole draft, and what is typed in it so far.
  const [commenting, setCommenting] = useState(false);
  const [comment, setComment] = useState("");
  const commentField = useRef<HTMLTextAreaElement>(null);
  const [local, setLocal] = useState<string | null>(null);
  const pendingChoiceSave = useRef<Promise<unknown> | null>(null);
  /**
   * Pasted, dropped or picked screenshots, held as blob URLs until the turn is
   * sent. Nothing is uploaded before then: a dialog someone closes without a
   * description must not leave files behind.
   */
  const [shots, setShots] = useState<{ file: File; url: string }[]>([]);
  const [dragging, setDragging] = useState(false);
  const uploaded = useRef<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const shotUrls = useRef<string[]>([]);
  shotUrls.current = shots.map((shot) => shot.url);
  useEffect(() => () => shotUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  const questions = stage === "questions" ? (plan?.questions ?? []) : [];
  const question: PlanningQuestion | undefined = questions[at];
  const last = at >= questions.length - 1;
  const pick = question ? picks[question.id] : undefined;
  // A draft is what the planner has written or asked: cards, or questions about them.
  const drafted = plan !== null && (cards.length > 0 || plan.questions.length > 0);
  const { canWrite } = useBoardMode();
  // Offline is treated like a busy planner: the draft stays, the writes do not
  // start. Nothing is queued for later.
  const stuck = working || saving || busy || !canWrite;
  /**
   * What the person would miss: their words and screenshots, a planner
   * conversation, or a turn still running.
   */
  const holding =
    working || saving || busy || session !== null || shots.length > 0 || text.trim() !== "";

  /**
   * Escape, the backdrop and the X share one door. It never throws work away:
   * a dialog that holds something is hidden, and only an empty one is closed.
   */
  const dismiss = async () => {
    if (holding) {
      // A field nobody can see must not keep the keyboard.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      onHide();
      return;
    }
    if (pendingChoiceSave.current) {
      try {
        await pendingChoiceSave.current;
      } catch (cause) {
        setLocal(message(cause, "could not save the planner choice"));
        return;
      }
    }
    onClose();
  };

  const saveChoice = (operation: void | Promise<void>) => {
    if (!operation) return;
    const pending = Promise.resolve(operation);
    pendingChoiceSave.current = pending;
    void pending.then(
      () => {
        if (pendingChoiceSave.current === pending) pendingChoiceSave.current = null;
      },
      (cause) => {
        if (pendingChoiceSave.current === pending) pendingChoiceSave.current = null;
        setLocal(message(cause, "could not save the planner choice"));
      },
    );
  };

  /** Where the turn landed, whatever door it came through. */
  const advance = (turn: TaskTurn, asked: number, mine: number) => {
    // The server finishes a turn Stop gave up on; it is discarded, not drawn.
    if (exited.current || mine !== generation.current) {
      void onDiscard(turn.id, turn.plan?.cards ?? []).catch(() => undefined);
      return;
    }
    setSession(turn.id);
    setPlan(turn.plan);
    setLocal(null);
    setCards(turn.plan?.cards ?? []);
    const landed = nextStage(turn.plan, asked);
    if (landed === "questions") {
      onQuestion?.(turn);
      setRound(asked);
      setAt(0);
      setPicks({});
    }
    setStage(landed);
  };

  /**
   * Clicking an option and typing are one answer, and the last thing touched
   * wins: a click clears what was typed, typing clears the click. Two half
   * answers would have to be merged by nobody.
   */
  const pickOption = (optionId: string) => {
    if (!question) return;
    setPicks((current) => ({ ...current, [question.id]: { optionId } }));
  };

  const pickTyped = (value: string) => {
    if (!question) return;
    setPicks((current) => ({ ...current, [question.id]: value ? { text: value } : {} }));
  };

  const next = () => (last ? void answer() : setAt((current) => current + 1));

  /**
   * One door for a paste, a drop and the picker. The strip is the limit, so the
   * board refuses the fifth screenshot here rather than at upload time, and any
   * new file clears the cached paths: the set the server knows has changed.
   */
  const attach = (files: readonly File[]) => {
    const picked = pickImages(files, MAX_ATTACHMENTS - shots.length);
    if (picked.error) setLocal(picked.error);
    if (picked.files.length === 0) return;
    // A screenshot that landed clears the last refusal; the strip is the answer.
    if (!picked.error) setLocal(null);
    uploaded.current = [];
    setShots((current) => [
      ...current,
      ...picked.files.map((file) => ({ file, url: URL.createObjectURL(file) })),
    ]);
  };

  const removeShot = (index: number) => {
    const shot = shots[index];
    if (shot) URL.revokeObjectURL(shot.url);
    uploaded.current = [];
    setShots((current) => current.filter((_, position) => position !== index));
  };

  /** Uploads once, then reuses the paths for every later turn in this session. */
  const uploadShots = async (): Promise<string[]> => {
    if (uploaded.current.length === shots.length) return uploaded.current;
    const paths: string[] = [];
    for (const shot of shots) {
      // oxlint-disable-next-line no-await-in-loop
      paths.push(await onUpload(shot.file));
    }
    uploaded.current = paths;
    if (exited.current) void onForget?.(paths).catch(() => undefined);
    return paths;
  };

  const start = async () => {
    const said = text.trim();
    if (!said || stuck) return;
    const mine = generation.current;
    setWorking(true);
    setStopped(false);
    setLocal(null);
    try {
      const attachments = await uploadShots();
      // Stop during the upload means no turn starts at all.
      if (mine !== generation.current) return;
      if (!exited.current) {
        advance(await onStart(said, attachments, thinking, model, turnHarness), 0, mine);
      }
    } catch (cause) {
      if (!exited.current && mine === generation.current) {
        setLocal(message(cause, "the planner could not start"));
      }
    } finally {
      if (mine === generation.current) setWorking(false);
    }
  };

  /** Ends the wait on this turn. The planner keeps going on the server; its answer is dropped. */
  const stop = () => {
    generation.current += 1;
    setWorking(false);
    setStopped(true);
    setLocal(null);
  };

  // One turn per round, not per question: three clicked answers are one message,
  // and sending them one at a time would cost three trips and three drafts.
  const answer = async (skip = false) => {
    if (stuck || !session) return;
    const payload = skip
      ? { text: SKIP_ANSWER, answers: [] as PlanAnswer[] }
      : picksPayload(questions, picks);
    const mine = generation.current;
    setWorking(true);
    setStopped(false);
    setLocal(null);
    try {
      advance(
        await onAnswer(
          session,
          payload.text,
          payload.answers,
          uploaded.current,
          thinking,
          model,
          turnHarness,
        ),
        round + 1,
        mine,
      );
    } catch (cause) {
      if (!exited.current && mine === generation.current) {
        setLocal(message(cause, "the planner could not take that answer"));
      }
    } finally {
      if (mine === generation.current) setWorking(false);
    }
  };

  /**
   * A comment on the whole draft is one planner turn in the dialog's own session.
   * The edits are saved first, so the turn reads what the person sees. If either
   * step fails the draft stays as it was and the comment stays in the box.
   */
  const rework = async () => {
    const said = comment.trim();
    if (!said || stuck || !session) return;
    const mine = generation.current;
    setWorking(true);
    setStopped(false);
    setLocal(null);
    try {
      if (onSavePlan) await onSavePlan(session, cards);
      if (exited.current || mine !== generation.current) return;
      const before = plan?.cards ?? [];
      const turn = await onAnswer(
        session,
        reworkMessage(said),
        [],
        uploaded.current,
        thinking,
        model,
        turnHarness,
      );
      advance(
        turn.plan
          ? { ...turn, plan: { ...turn.plan, cards: keepEdits(before, cards, turn.plan.cards) } }
          : turn,
        0,
        mine,
      );
      // A stopped comment stays in the box, so the person can send it again.
      if (mine === generation.current) {
        setComment("");
        setCommenting(false);
      }
    } catch (cause) {
      if (!exited.current && mine === generation.current) {
        setLocal(message(cause, "the planner could not rework the draft"));
      }
    } finally {
      if (mine === generation.current) setWorking(false);
    }
  };

  const auto = (leaving = false) => {
    const said = text.trim();
    if (!said || (!leaving && stuck) || exited.current) return;
    if (leaving) cancelPlanning(false);
    const title = said.split("\n")[0]!.slice(0, 120);
    onQuick(
      {
        id: "",
        title,
        goal: said,
        out_of_scope: "",
        acceptance: "",
        likely_files: [],
        rationale: "",
        assumed: [],
        decided: [],
      },
      shots.map((shot) => shot.file),
      harness,
    );
    onClose();
  };

  // Empty or stuck: neither Plan nor the skip lightning can start anything.
  const blocked = stuck || !text.trim();

  const cancelPlanning = (close = true) => {
    exited.current = true;
    if (session) void onDiscard(session, cards).catch(() => undefined);
    if (uploaded.current.length) void onForget?.(uploaded.current).catch(() => undefined);
    if (close) onClose();
  };

  const confirm = async () => {
    if (stuck || !session) return;
    setSaving(true);
    setLocal(null);
    try {
      // With planner choice off the developer agent runs, so no card keeps a harness or model.
      const outgoing = run && !run.plannerChoice ? cards.map(withoutDeveloperPick) : cards;
      await onConfirm(session, outgoing, uploaded.current, { plannerHarness: harness });
      onClose();
    } catch (cause) {
      setLocal(message(cause, "could not create those tickets"));
    } finally {
      setSaving(false);
    }
  };

  const discard = async () => {
    if (working || !session) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      await onDiscard(session, cards);
    } catch {
      // Whatever is left on the board is still a draft, and a draft is not a
      // ticket: failing to drop it costs the person a click, not a run.
    } finally {
      // Nothing on the board points at these files, and the person said no.
      if (uploaded.current.length > 0) void onForget?.(uploaded.current).catch(() => undefined);
      setSaving(false);
      onClose();
    }
  };

  // A step is a screen, so on a desktop the thing it is asking you to do has
  // the focus. A phone is not asked: focusing the box raises the keyboard over
  // the screen that just opened, so the person taps when they mean to type.
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!hidden && stage === "describe" && !isCoarsePointer()) field.current?.focus();
  }, [stage, hidden]);

  useEffect(() => {
    if (commenting && !isCoarsePointer()) commentField.current?.focus();
  }, [commenting]);

  /**
   * The keyboard is the same three things the footer offers, and nothing else:
   * `1`–`9` pick an option, `Enter` advances, `Escape` leaves. A keystroke that
   * belongs to a field belongs to the field — typing "2" into an answer is not a
   * shortcut, which is why the answer box is never focused for the person.
   * A hidden dialog hears none of them: the board owns the keyboard then.
   */
  useEffect(() => {
    if (hidden) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") {
        event.preventDefault();
        void dismiss();
        return;
      }
      if (stage !== "questions" || !question || stuck) return;
      // The answer box and the composer own their own keys, including Enter.
      if (isTextEntry(event.target)) return;

      const digit = /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
      const option = digit > 0 ? question.options[digit - 1] : undefined;
      if (option) {
        event.preventDefault();
        pickOption(option.id);
        return;
      }
      // A focused button owns Enter: pressing it twice must not both press the
      // button and advance the screen.
      if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        next();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const missing = cards.flatMap((card) => checkSpecGaps(card));

  return (
    <div
      hidden={hidden}
      className={cn(
        "glass-scrim fixed inset-0 z-50 items-stretch justify-center p-0 sm:items-start sm:p-4 sm:pt-[12vh]",
        // A display class beats the `hidden` attribute, so it has to switch too.
        hidden ? "hidden" : "flex",
      )}
      onClick={(event) => {
        // A click on the backdrop is the same door as Escape and the close
        // button. Checking the target keeps a drag that began inside the card
        // from closing it when the pointer happens to leave the panel.
        if (event.target === event.currentTarget) void dismiss();
      }}
      onDragOver={(event) => {
        if (stage !== "describe" || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        // Moving between children is not leaving the dialog; only a pointer
        // that has left it ends the highlight.
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={(event) => {
        // Dropping a file on a page without this handler opens the file and
        // loses the sentence, so the whole dialog accepts the drop.
        if (stage !== "describe") return;
        event.preventDefault();
        setDragging(false);
        attach([...event.dataTransfer.files]);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New task"
        data-stage={stage}
        className={cn(
          "glass-pop flex h-[100dvh] max-h-[100dvh] w-full max-w-none flex-col overflow-hidden border-0 pt-[env(safe-area-inset-top)] transition-shadow sm:h-auto sm:max-h-[78vh] sm:max-w-xl sm:rounded-2xl",
          dragging && "ring-2 ring-ink-faint",
        )}
      >
        <header className="flex h-12 shrink-0 items-center gap-2.5 border-b border-[var(--glass-line)] px-4">
          <span className="glass-chip grid size-6 place-items-center rounded-md">
            <Sparkles className="size-3.5 text-ink-soft" />
          </span>
          <h2 className="text-[13.5px] font-semibold text-ink">{heading(stage, cards.length)}</h2>
          {stage === "questions" && questions.length > 0 && (
            <span className="text-[12px] text-ink-faint tabular-nums">
              question {at + 1} of {questions.length}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1">
            {drafted && (
              <button
                type="button"
                onClick={() => setCommenting((open) => !open)}
                disabled={stuck}
                aria-label="Add a comment to the draft"
                aria-expanded={commenting}
                title="Comment on the whole draft — the planner reworks it"
                className={cn(
                  "grid size-7 place-items-center rounded-md hover:bg-picked hover:text-ink disabled:opacity-30",
                  commenting ? "bg-picked text-ink" : "text-ink-faint",
                )}
              >
                <MessageSquare className="size-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void dismiss()}
              className="grid size-7 place-items-center rounded-md text-ink-faint hover:bg-picked hover:text-ink"
              aria-label="Close new task"
            >
              <X className="size-4" />
            </button>
          </div>
        </header>

        <div
          className={cn(
            "min-h-0 flex-1 overflow-y-auto px-4 py-3",
            // The effort list opens upward into this space. An empty description
            // would otherwise leave the dialog too short to show all seven rows
            // without clipping the top of the list.
            stage === "describe" && "min-h-[200px]",
          )}
        >
          {commenting && drafted && (
            <form
              aria-label="Comment on the draft"
              className="mb-3 space-y-2 rounded-lg border border-line bg-canvas px-3 py-2.5"
              onSubmit={(event) => {
                event.preventDefault();
                void rework();
              }}
            >
              <textarea
                ref={commentField}
                rows={3}
                value={comment}
                maxLength={COMMENT_CHARS}
                disabled={stuck}
                aria-label="Comment on the draft"
                placeholder="What should change in the whole draft? The planner revises it and keeps what you edited that the comment does not touch."
                onChange={(event) => setComment(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void rework();
                  }
                }}
                className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-faint"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={working}
                  onClick={() => {
                    setComment("");
                    setCommenting(false);
                  }}
                  className="rounded-md px-2 py-1.5 text-[12.5px] text-ink-soft hover:bg-picked disabled:opacity-30"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={stuck || !comment.trim()}
                  className="rounded-md bg-ink px-3 py-1.5 text-[13px] font-medium text-on-ink disabled:opacity-30"
                >
                  {working ? "Reworking…" : "Rework the draft"}
                </button>
              </div>
            </form>
          )}

          {stage === "describe" && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void start();
              }}
            >
              <label className="flex items-start">
                <textarea
                  ref={field}
                  rows={6}
                  value={text}
                  maxLength={MAX_MESSAGE_CHARS}
                  aria-label="Describe the task"
                  placeholder="What needs doing? A sentence is enough — the planner asks about the rest, and writes the title, scope and criteria for you."
                  onChange={(event) => setText(event.target.value)}
                  onPaste={(event) => {
                    // A screenshot paste is the screenshot, not a filename. Text
                    // in the clipboard still pastes normally, so the same box
                    // takes both without a mode.
                    const files = [...event.clipboardData.files];
                    if (files.length === 0) return;
                    event.preventDefault();
                    attach(files);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void start();
                    }
                  }}
                  className="max-h-48 w-full resize-none bg-transparent text-[14px] leading-relaxed text-ink outline-none placeholder:text-ink-faint"
                />
              </label>

              {shots.length > 0 && (
                <ul aria-label="Attached screenshots" className="mt-1 flex flex-wrap gap-2">
                  {shots.map((shot, index) => (
                    <li key={shot.url} className="relative">
                      <img
                        src={shot.url}
                        alt={shot.file.name || `Screenshot ${index + 1}`}
                        className="h-16 w-24 rounded-md border border-line object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => removeShot(index)}
                        aria-label={`Remove ${shot.file.name || "screenshot"}`}
                        className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full border border-line bg-surface text-ink-soft shadow-sm hover:text-ink"
                      >
                        <X className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </form>
          )}

          {stage === "questions" && question && (
            <QuestionStep
              question={question}
              pick={pick}
              onPick={(optionId) => pickOption(optionId)}
              onTyped={(value) => pickTyped(value)}
              onNext={next}
            />
          )}

          {stage === "review" && (
            <div className="space-y-3">
              {/*
               * The card and the run have to agree on what done means. The
               * planner already read this workflow; showing it here is the
               * person's check that it did.
               */}
              <div className="flex items-start gap-2 rounded-lg border border-line bg-canvas px-3 py-2">
                <NotebookPen className="mt-0.5 size-3.5 shrink-0 text-ink-faint" />
                <p className="text-[12px] leading-snug text-ink-soft">
                  {workflow && hasWorkflow(workflow)
                    ? `Will run with the In Progress workflow${
                        workflow.checks.length > 0
                          ? `: ${workflow.checks.map((item) => item.label).join(" · ")}`
                          : ""
                      }.`
                    : "Will run with the board defaults."}
                </p>
              </div>
              {shots.length > 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2">
                  <div className="flex gap-1.5">
                    {shots.map((shot) => (
                      <img
                        key={shot.url}
                        src={shot.url}
                        alt=""
                        className="h-9 w-12 rounded border border-line object-cover"
                      />
                    ))}
                  </div>
                  <p className="text-[12px] leading-snug text-ink-soft">
                    {shots.length === 1
                      ? "The screenshot goes"
                      : `All ${shots.length} screenshots go`}{" "}
                    with the ticket as a reference for the agent.
                  </p>
                </div>
              )}
              <p className="text-[12.5px] leading-snug text-ink-soft">
                {plan?.reply?.trim() || "Here is what I would run."} Everything below is editable —
                nothing starts until you confirm.
              </p>
              {cards.map((card, index) => (
                <CardSheet
                  key={card.id || index}
                  card={card}
                  index={index}
                  total={cards.length}
                  homeRepoName={homeRepoName}
                  repoOptions={repoOptions}
                  run={run}
                  onChange={(patch) =>
                    setCards((current) =>
                      current.map((item, i) => (i === index ? { ...item, ...patch } : item)),
                    )
                  }
                />
              ))}
            </div>
          )}

          {stage === "empty" && (
            <div className="space-y-2 py-2">
              <p className="text-[13px] leading-relaxed text-ink">
                {plan?.reply?.trim() || "I could not turn that into a card."}
              </p>
              <p className="text-[12px] leading-snug text-ink-faint">
                Nothing was created. Say it another way, or add what a finished version would look
                like.
              </p>
            </div>
          )}

          {(working || (stopped && stage !== "review")) && (
            <div className="pt-2">
              {/*
               * What the turn is doing, not a sentence about what it is doing.
               * A first turn reads the repo and builds the map, which is the one
               * stretch that used to sit on a fixed line for a minute and look
               * like nothing was happening.
               */}
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  {working && <TurnLine status={status} indexing={indexing} />}
                </div>
                {working && !saving && (
                  <button
                    type="button"
                    onClick={stop}
                    aria-label="Stop the planner"
                    className="shrink-0 rounded-md border border-line px-2.5 py-1 text-[12.5px] text-ink-soft hover:bg-picked hover:text-ink"
                  >
                    Stop
                  </button>
                )}
                {!working && (
                  <button
                    type="button"
                    onClick={() => cancelPlanning()}
                    className="shrink-0 rounded-md border border-line px-2.5 py-1 text-[12.5px] text-ink-soft hover:bg-picked hover:text-ink"
                  >
                    Discard
                  </button>
                )}
              </div>
              {working && <ActionList actions={status?.actions} />}
            </div>
          )}

          {local && (
            <p className="mt-2 rounded-md border border-danger-line bg-danger-soft px-2.5 py-2 text-[12.5px] text-danger-ink">
              {local}
            </p>
          )}
        </div>

        <footer className="flex shrink-0 items-center gap-2 border-t border-[var(--glass-line)] bg-sunken/40 px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:pb-2.5">
          {!working && (stage === "describe" || stage === "questions") && (
            <>
              <PlannerPicker
                harness={harness}
                harnesses={PLANNER_HARNESSES}
                onHarnessChange={chooseHarness}
                model={model}
                models={plannerModelsFor(harness)}
                defaultModelLabel={plannerDefaultFor(harness)}
                onModelChange={(selectedModel) => {
                  setModel(selectedModel);
                  saveChoice(onPlannerModel?.(selectedModel));
                }}
                disabled={stuck}
              />
              <ThinkingSlider
                value={thinking}
                defaultValue={defaultThinking}
                levels={effortLevelsFor(harness)}
                onChange={(level) => {
                  setThinking(level);
                  saveChoice(onPlannerThinking?.(level));
                }}
                disabled={stuck}
              />
            </>
          )}
          <div className="min-w-0 flex-1 overflow-x-auto sm:overflow-visible">
            <div className="flex w-max items-center gap-2 sm:w-full">
              {!canWrite ? (
                <span className="text-[11.5px] text-warning-ink">
                  Mac offline. The draft is kept; starting is disabled.
                </span>
              ) : null}
              {stage === "describe" && !working && (
                <>
                  <button
                    type="button"
                    disabled={stuck || shots.length >= MAX_ATTACHMENTS}
                    onClick={() => picker.current?.click()}
                    aria-label="Attach a screenshot"
                    title={
                      shots.length >= MAX_ATTACHMENTS
                        ? `Up to ${MAX_ATTACHMENTS} screenshots`
                        : "Attach a screenshot — or paste one, or drop it on the box"
                    }
                    className="grid size-7 place-items-center rounded-md text-ink-faint hover:bg-picked hover:text-ink disabled:opacity-30"
                  >
                    <ImagePlus className="size-4" />
                  </button>
                  <input
                    ref={picker}
                    type="file"
                    accept={IMAGE_ACCEPT}
                    multiple
                    hidden
                    onChange={(event) => {
                      attach([...(event.target.files ?? [])]);
                      // The same file cannot be picked twice in a row otherwise.
                      event.target.value = "";
                    }}
                  />
                  <span className="hidden md:inline-flex">
                    <VoiceButton
                      dictation={dictation}
                      disabled={stuck}
                      suspended={hidden}
                      value={text}
                      onChange={setText}
                      onNote={setLocal}
                    />
                  </span>
                </>
              )}

              {stage === "questions" && !working && (
                <>
                  <button
                    type="button"
                    disabled={at === 0 || stuck}
                    onClick={() => setAt((current) => Math.max(0, current - 1))}
                    className="flex items-center gap-1 rounded-md px-2 py-1.5 text-[12.5px] text-ink-soft hover:bg-picked disabled:opacity-30"
                  >
                    <ArrowLeft className="size-3.5" />
                    Back
                  </button>
                  {/* An unanswered question is not a blocker: the planner drafts
                  anyway, and a card is easier to correct than a question. */}
                  <button
                    type="button"
                    disabled={stuck}
                    onClick={() => void answer(true)}
                    className="rounded-md px-2 py-1.5 text-[12.5px] text-ink-soft hover:bg-picked disabled:opacity-30"
                    title="Send the rest of the answers and let the planner choose"
                  >
                    Not sure
                  </button>
                  <button
                    type="button"
                    disabled={stuck}
                    onClick={next}
                    className="ml-auto flex items-center gap-1 rounded-md bg-ink px-3 py-1.5 text-[13px] font-medium text-on-ink disabled:opacity-30"
                  >
                    {last ? "Continue" : "Next"}
                    <ArrowRight className="size-3.5" />
                  </button>
                </>
              )}

              {stage === "review" && (
                <>
                  <Hint>
                    {missing.length > 0
                      ? `${missing.length} field${missing.length === 1 ? "" : "s"} still missing`
                      : `${cards.length} card${cards.length === 1 ? "" : "s"} · starts as soon as you confirm`}
                  </Hint>
                  <button
                    type="button"
                    disabled={stuck}
                    onClick={() => void discard()}
                    className="ml-auto flex items-center gap-1 rounded-md px-2 py-1.5 text-[12.5px] text-ink-soft hover:bg-picked disabled:opacity-30"
                  >
                    <Trash2 className="size-3.5" />
                    Discard
                  </button>
                  <button
                    type="button"
                    disabled={stuck || cards.length === 0 || missing.length > 0}
                    onClick={() => void confirm()}
                    className="rounded-md bg-ink px-3 py-1.5 text-[13px] font-medium text-on-ink disabled:opacity-30"
                  >
                    {saving ? "Creating…" : "Confirm"}
                  </button>
                </>
              )}

              {stage === "empty" && (
                <>
                  <Hint>Nothing was created.</Hint>
                  <button
                    type="button"
                    disabled={stuck}
                    onClick={() => setStage("describe")}
                    className="ml-auto rounded-md border border-line px-3 py-1.5 text-[13px] font-medium text-ink hover:bg-picked disabled:opacity-30"
                  >
                    Rewrite it
                  </button>
                </>
              )}
            </div>
          </div>
          {/* Outside the scrolling strip so it stays at the footer's right edge on mobile. */}
          {(stage === "describe" || (working && stage === "questions")) && (
            <div className="flex shrink-0 items-center" data-start-split="">
              {/* Always on the right, so the dialog's next step is never hidden; it
              wakes up once there is something to plan. */}
              {(stage === "describe" || text.trim()) && (
                <div className="inline-flex overflow-hidden rounded-md bg-ink text-on-ink shadow-sm">
                  {stage === "describe" && !working && (
                    <button
                      type="button"
                      disabled={blocked}
                      onClick={() => void start()}
                      title="Plan (Enter)"
                      className="inline-flex h-8 items-center px-3 text-[13px] font-medium enabled:hover:bg-ink/85 disabled:opacity-30"
                    >
                      Plan
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={working ? "Finish in auto" : "Skip planning"}
                    title={working ? "Finish in auto" : "Skip planning"}
                    disabled={blocked && !working}
                    onClick={() => auto(working)}
                    className={cn(
                      "group grid h-8 w-8 place-items-center hover:bg-ink/85 disabled:opacity-30",
                      stage === "describe" && !working && "border-l border-on-ink/25",
                    )}
                  >
                    <Zap
                      className="size-3.5 group-enabled:group-hover:fill-current"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              )}
            </div>
          )}
        </footer>
      </div>
    </div>
  );
}

function heading(stage: WizardStage, cards: number): string {
  switch (stage) {
    case "questions":
      return "A decision before I draft";
    case "review":
      return cards === 1 ? "Review the card" : `Review ${cards} cards`;
    case "empty":
      return "Not enough to go on";
    default:
      return "New task";
  }
}

function Hint({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("flex items-center gap-1.5 text-[11.5px] text-ink-faint", className)}>
      {children}
    </span>
  );
}

/**
 * One question, one screen. The options are the ones the planner derived, each
 * with what it costs; "something else" is always the last option, because the
 * planner's list is a guess and the person's own words are not.
 */
export function QuestionStep({
  question,
  pick,
  onPick,
  onTyped,
  onNext,
}: {
  question: PlanningQuestion;
  pick: PlanPick | undefined;
  onPick: (optionId: string) => void;
  onTyped: (value: string) => void;
  onNext: () => void;
}) {
  // The field is a peer of the options, not a reveal behind one: a person who
  // has an answer the planner did not think of should not have to find a door.
  // What it must not become is the default — so it sits below the list, in the
  // same weight as an option, and says "or".
  const typed = Boolean(pick?.text?.trim());

  return (
    <section aria-label="Question" className="space-y-2">
      <p className="text-[14px] font-medium leading-snug text-ink">{question.text}</p>
      <p className="text-[11.5px] leading-snug text-ink-faint">
        {question.derived && question.evidence ? question.evidence : "my guess, not the repo"}
      </p>

      <div className="space-y-1 pt-1">
        {question.options.map((option, index) => {
          const picked = !typed && pick?.optionId === option.id;
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={picked}
              onClick={() => onPick(option.id)}
              className={cn(
                "flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors",
                // Picked is a fill first: a darker border alone is too quiet to
                // read at a glance across a list of same-shaped rows.
                picked
                  ? "border-ink-faint bg-picked"
                  : "border-line bg-surface hover:border-ink-faint",
              )}
            >
              {/* The number is the shortcut, so it has to be visible to be one. */}
              <kbd className="mt-0.5 grid size-4 shrink-0 place-items-center rounded border border-line bg-canvas text-[10px] text-ink-faint tabular-nums">
                {index + 1}
              </kbd>
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-[13px] text-ink">
                  {option.label}
                  {option.recommended && (
                    <span className="rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-ink-soft">
                      Recommended
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block text-[11.5px] leading-snug text-ink-faint">
                  {option.cost}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <label className="block pt-0.5">
        <span className="text-[11px] text-ink-faint">or say it in your own words</span>
        <input
          value={pick?.text ?? ""}
          aria-label="Your answer"
          placeholder={`None of these — ${question.text.replace(/\?$/, "").toLowerCase()}`}
          onChange={(event) => onTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            onNext();
          }}
          className={cn(
            "mt-0.5 w-full rounded-md border bg-surface px-2.5 py-1.5 text-[13px] text-ink outline-none transition-colors placeholder:text-ink-faint",
            typed ? "border-ink-faint" : "border-line focus:border-ink-faint",
          )}
        />
      </label>
    </section>
  );
}

/**
 * The card the planner wrote, as a page. It is a sheet rather than a summary on
 * purpose: the person is agreeing to run this, and every line here is something
 * an agent will act on. The page is the same one the panel's review dialog
 * draws, so a spec reads the same wherever it is read.
 */
export function CardSheet({
  card,
  index,
  total,
  homeRepoName,
  repoOptions,
  run,
  onChange,
}: {
  card: DraftCard;
  index: number;
  total: number;
  /** Named on a card with no added repo; "this repo" when the name is not known. */
  homeRepoName?: string;
  repoOptions?: string[];
  /** The developer run's defaults; absent hides the card's model and effort. */
  run?: RunDefaults;
  onChange: (patch: Partial<DraftCard>) => void;
}) {
  const gaps = checkSpecGaps(card);

  return (
    <div
      className={cn(
        "rounded-lg border bg-canvas px-3 py-3",
        gaps.length ? "border-dashed border-warning-line" : "border-line",
      )}
    >
      {(total > 1 || card.board) && (
        <p className="flex items-center gap-2 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-faint">
          {total > 1 && (
            <span>
              Card {index + 1} of {total}
            </span>
          )}
          {/* Where it runs: a card for a project repository runs in that repository. */}
          <span
            data-testid="card-board"
            className="rounded border border-line px-1.5 py-px normal-case tracking-normal text-ink-soft"
          >
            {card.board ?? homeRepoName ?? "this repo"}
          </span>
        </p>
      )}
      {repoOptions && repoOptions.length > 1 && (
        <label className="mb-2 block text-[11px] font-medium text-ink-soft">
          Repository
          <select
            aria-label={`Repository for ${card.title}`}
            value={card.board ?? ""}
            onChange={(event) => onChange({ board: event.target.value || undefined })}
            className="mt-1 block h-8 w-full rounded-md border border-line bg-surface px-2 text-[12px] text-ink"
          >
            <option value="">Choose a repository</option>
            {repoOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      {run && !run.plannerChoice && (
        <p
          data-testid="card-run-note"
          className="mb-2 border-b border-line pb-2 text-[11.5px] leading-snug text-ink-soft"
        >
          {`Planner choice is off, so the developer agent's choice overrides the planner's. This card runs with ${developerRunLabel(run)}.`}
        </p>
      )}
      {run?.plannerChoice && (
        <div
          data-testid="card-run"
          className="mb-2 flex flex-wrap items-center gap-2 border-b border-line pb-2"
        >
          <span className="text-[11px] font-medium uppercase tracking-wide text-ink-faint">
            Run with
          </span>
          <PlannerPicker
            subject="Run"
            harness={card.developer_harness ?? run.harness ?? "pi"}
            harnesses={PLANNER_HARNESSES}
            onHarnessChange={(harness) => {
              run.onHarnessChange?.(harness);
              onChange({ developer_harness: harness, model: undefined });
            }}
            model={card.model ?? ""}
            defaultModelLabel={
              ((card.developer_harness ?? run.harness) === run.harness ? run.model : "") ||
              run.defaultFor?.(card.developer_harness ?? run.harness ?? "pi")
            }
            models={card.developer_harness ? run.modelsFor?.(card.developer_harness) : run.models}
            onModelChange={(model) =>
              onChange({
                developer_harness: card.developer_harness ?? run.harness ?? "pi",
                model: model || undefined,
              })
            }
          />
          <ThinkingSlider
            subject="Run"
            direction="down"
            value={card.thinking ?? run.thinking}
            defaultValue={run.thinking}
            levels={effortLevelsFor(card.developer_harness ?? run.harness)}
            onChange={(level) => onChange({ thinking: level })}
          />
        </div>
      )}
      <SpecDocument card={card} onChange={onChange} />

      {card.assumed.length > 0 && (
        <ul className="mt-2 space-y-0.5 border-t border-line pt-1.5">
          {card.assumed.map((line) => (
            <li key={line} className="text-[11px] leading-snug text-warning-ink">
              assumed · {line}
            </li>
          ))}
        </ul>
      )}

      {card.decided.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 border-t border-line pt-1.5">
          {card.decided.map((line) => (
            <li key={line} className="text-[11px] leading-snug text-success-ink">
              you chose · {line}
            </li>
          ))}
        </ul>
      )}

      {card.rationale && (
        <p className="mt-1.5 border-t border-line pt-1.5 text-[11px] leading-snug text-ink-faint">
          {card.rationale}
        </p>
      )}

      {gaps.length > 0 && (
        <p className="mt-1.5 text-[11px] leading-snug text-warning-ink">
          Needs {gaps.join(", ")} before it can run.
        </p>
      )}

      {card.skills && card.skills.length > 0 && (
        // The skills the planner chose are pasted into the run's prompt whole,
        // so the person sees each one and can take it off before it runs.
        <div
          data-testid="card-skills"
          className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-line pt-2"
        >
          <span className="text-[11px] font-medium uppercase tracking-wide text-ink-faint">
            Skills
          </span>
          {card.skills.map((skill) => (
            <span
              key={skill.id}
              data-skill-id={skill.id}
              className="inline-flex items-center gap-1 rounded border border-line bg-surface px-1.5 py-px text-[11.5px] text-ink-soft"
            >
              {skill.name}
              <button
                type="button"
                aria-label={`Remove skill ${skill.name}`}
                onClick={() => {
                  const rest = (card.skills ?? []).filter((kept) => kept.id !== skill.id);
                  onChange({ skills: rest.length > 0 ? rest : undefined });
                }}
                className="text-ink-faint hover:text-ink"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** What a card's developer run uses when the card does not choose. */
export interface RunDefaults {
  /**
   * Whether the planner's choice is on. Off, the developer agent's choice
   * overrides it: a card shows a note naming that run instead of a picker.
   */
  plannerChoice: boolean;
  /** The developer profile's model; empty is the harness default. */
  model: string;
  /** The developer profile's thinking level. */
  thinking: ThinkingLevel;
  /** What the developer harness listed. */
  models: readonly string[];
  harness?: string;
  modelsFor?: (harness: string) => readonly string[] | undefined;
  /** The model a harness runs when given none, when that can be known. */
  defaultFor?: (harness: string) => string | undefined;
  onHarnessChange?: (harness: string) => void;
}

/**
 * A card with planner choice off keeps no harness, model or effort of its own:
 * the developer agent's profile runs, so the note's three names are what runs.
 */
function withoutDeveloperPick(card: DraftCard): DraftCard {
  return { ...card, developer_harness: undefined, model: undefined, thinking: undefined };
}

/** The harness, model and effort the developer agent runs, as the override note names them. */
function developerRunLabel(run: RunDefaults): string {
  const harness = run.harness ?? "pi";
  const harnessName = PLANNER_HARNESSES.find((item) => item.id === harness)?.label ?? harness;
  const model = run.model || run.defaultFor?.(harness) || "";
  return `${harnessName} · ${model ? modelLabel(model) : HARNESS_CHOICE} · ${run.thinking}`;
}
