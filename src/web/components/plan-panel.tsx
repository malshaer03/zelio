import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  ChevronsRight,
  ListChecks,
  Loader2,
  MessageSquarePlus,
  Sparkles,
  X,
} from "lucide-react";
import type {
  ChatMessage,
  DraftCard,
  Plan,
  PlanAnswer,
  PlanningQuestion,
} from "../../orchestrator/types.js";
import { MAX_MESSAGE_CHARS } from "../../limits.js";
import { checkSpecGaps, type RepoStatus, type TurnStatus } from "../lib/api";
import { answerPayload, SKIP_ANSWER } from "../lib/capture";
import { Markdown } from "./markdown";
import { ActionList, TurnLine, useNow } from "./turn-line";
import { cn } from "../lib/utils";
import { SpecDocument } from "./spec-document";

/**
 * The orchestrator lives in a docked panel rather than a modal: planning is a
 * conversation you dip into while the board stays visible beside it, not a
 * decision screen that blocks the board. It takes its own width (a flex
 * sibling), so the columns give up space and scroll instead of being covered.
 *
 * Drafts are a place, not a phase. The chat stays a chat, and the cards wait
 * behind a counter in the composer until someone opens them. They open as a
 * dialog over the board, not as a second layout inside the panel: a 400px
 * column that swaps its whole contents is a UI inside a UI, and Esc has to put
 * you back in the composer without a round trip. The checkbox is still
 * permission to run, so the dialog has to show the spec, the files, and the
 * assumptions the agent made.
 */

/** Two drafts are the same draft when their fields match, including ids. */
const signature = (cards: DraftCard[]): string => JSON.stringify(cards);

export function PlanPanel({
  messages,
  plan,
  busy,
  error,
  repo,
  status,
  onSend,
  onConfirm,
  onSavePlan,
  onReset,
  onMinimize,
  fluid = false,
  chatMode = false,
  threadId,
  title = "Orchestrator",
  composerDisabled = false,
  controls,
  emptyStateAction,
}: {
  messages: ChatMessage[];
  plan: Plan | null;
  busy: boolean;
  repo: RepoStatus | null;
  /** What the harness says the turn is doing, or null between turns. */
  status: TurnStatus | null;
  error: string | null;
  onSend: (text: string, answers?: PlanAnswer[]) => void;
  onConfirm: (cards: { card: DraftCard; checked: boolean }[]) => Promise<void>;
  onSavePlan: (cards: DraftCard[]) => Promise<void>;
  onReset: () => void;
  onMinimize?: () => void;
  /** Full-page chat surface instead of the 400px docked panel. */
  fluid?: boolean;
  /** Standalone chat: no draft questions, no drafts button — board work lives elsewhere. */
  chatMode?: boolean;
  /** Chat thread this panel shows; namespaces the persisted composer draft. */
  threadId?: string;
  title?: string;
  /** Read-only surface (offline/remote): the composer explains itself instead of failing on send. */
  composerDisabled?: boolean;
  /** Composer controls (model picker, thinking, context) rendered above the box. */
  controls?: ReactNode;
  /** Replaces the empty state's call-to-action pill (Chat puts Pick project there). */
  emptyStateAction?: ReactNode;
}) {
  const draftKey = threadId ? `zelio.chatDraft.${threadId}` : null;
  const [draft, setDraft] = useState(() =>
    draftKey ? (window.localStorage.getItem(draftKey) ?? "") : "",
  );
  const [queued, setQueued] = useState<string[]>([]);
  const [cards, setCards] = useState<DraftCard[]>(() => plan?.cards ?? []);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [seen, setSeen] = useState<string>(() => signature(plan?.cards ?? []));

  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const latest = useRef<DraftCard[]>(cards);
  latest.current = cards;

  // Per-thread composer drafts: switching threads must not lose typed words
  // (pi-gui keeps them per thread too). Persisted on change, cleared on send.
  useEffect(() => {
    if (!draftKey) return;
    if (draft) window.localStorage.setItem(draftKey, draft);
    else window.localStorage.removeItem(draftKey);
  }, [draft, draftKey]);

  // Queued follow-ups belong to the thread they were typed in; a switch drops
  // them rather than firing them into the newly selected conversation.
  useEffect(() => {
    setQueued([]);
  }, [threadId]);

  // When a turn settles, the next queued follow-up goes. Busy is the host's
  // word for "a turn is in flight", so this never races the server's one-turn
  // lock.
  useEffect(() => {
    if (busy || queued.length === 0) return;
    const [next, ...rest] = queued;
    setQueued(rest);
    if (next) onSend(next);
  }, [busy, queued, onSend]);

  // Autoscroll, the usual chat contract: follow the tail while the person is
  // at (or near) the bottom; once they scroll up to read, stop — new tokens
  // must not yank the view away. They get a jump-to-latest pill instead.
  const [following, setFollowing] = useState(true);
  const scrollToBottom = useCallback(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, []);
  useEffect(() => {
    if (following) scrollToBottom();
  }, [messages, plan, busy, following, scrollToBottom]);
  const onScrollerScroll = () => {
    const element = scroller.current;
    if (!element) return;
    setFollowing(isNearBottom(element.scrollTop, element.clientHeight, element.scrollHeight));
  };
  const jumpToLatest = () => {
    setFollowing(true);
    scrollToBottom();
  };

  // The server owns the draft. An edit that has already been saved comes back
  // identical, so this only replaces the local copy when the agent changed it.
  useEffect(() => {
    const incoming = signature(plan?.cards ?? []);
    setCards((current) => (signature(current) === incoming ? current : (plan?.cards ?? [])));
  }, [plan]);

  // Nothing to review means nothing to show: confirm closes the dialog.
  useEffect(() => {
    if (cards.length === 0) setReviewing(false);
  }, [cards.length]);

  // A new draft lights the counter; it does not steal focus. The person asked
  // for a draft, not for a dialog over the board while they are still talking.
  useEffect(() => {
    if (!reviewing) return;
    setSeen(signature(cards));
  }, [cards, reviewing]);

  // The composer is where a session starts. Closing the dialog is not this
  // effect's business: the dialog hands focus back to the counter that opened
  // it, and stealing it back here would make Esc land somewhere else.
  useEffect(() => {
    input.current?.focus();
  }, []);

  // Leaving with an unsaved edit would hand the next turn a version of the
  // draft the person never approved.
  useEffect(
    () => () => {
      if (saveTimer.current === undefined) return;
      window.clearTimeout(saveTimer.current);
      void onSavePlan(latest.current).catch(() => undefined);
    },
    [onSavePlan],
  );

  // The signature doubles as the pulse's identity: a new draft set is a new
  // key, so the one-shot animation restarts for the arrival and for nothing else.
  const draftSignature = signature(cards);
  const unseen = cards.length > 0 && !reviewing && draftSignature !== seen;
  const gapped = cards.filter((card) => checkSpecGaps(card).length > 0).length;
  // Questions are drawn as cards with their options, so answering is a click and
  // never a paragraph. They come from the plan, which is stored, so a reload
  // puts them back.
  const questions = plan?.questions ?? [];

  const save = (next: DraftCard[]) => {
    if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = undefined;
      void onSavePlan(next).catch(() => undefined);
    }, 500);
  };

  const edit = (index: number, patch: Partial<DraftCard>) => {
    const next = cards.map((item, i) => (i === index ? { ...item, ...patch } : item));
    setCards(next);
    save(next);
  };

  // Dropping a card is a decision, so it goes through the same autosave as an
  // edit instead of becoming a sentence the planner has to infer next turn.
  const remove = (index: number) => {
    const gone = cards[index];
    const next = cards.filter((_, i) => i !== index);
    setCards(next);
    if (gone) {
      setChecked((current) => {
        const kept = new Set(current);
        kept.delete(gone.id);
        return kept;
      });
    }
    save(next);
  };

  const charCounter = (
    <span
      aria-label={`${draft.length} of ${MAX_MESSAGE_CHARS} characters`}
      className={`shrink-0 text-[11px] tabular-nums ${
        draft.length >= MAX_MESSAGE_CHARS ? "text-warning-ink" : "text-ink-faint"
      }`}
    >
      {draft.length}/{MAX_MESSAGE_CHARS}
    </span>
  );

  const send = () => {
    const text = draft.trim();
    if (!text || composerDisabled) return;
    // Sending re-follows the tail: the person's own turn lands at the bottom.
    setFollowing(true);
    setDraft("");
    if (busy) {
      // pi-gui's Enter-mid-run: queue it, visibly, above the composer.
      setQueued((current) => [...current, text]);
      return;
    }
    onSend(text);
  };

  const close = () => {
    if (saveTimer.current !== undefined) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
      void onSavePlan(latest.current).catch(() => undefined);
    }
    setReviewing(false);
  };

  return (
    <aside
      className={
        fluid
          ? "flex h-full w-full min-h-0 min-w-0 flex-col bg-surface"
          : "flex w-[400px] shrink-0 flex-col border-l border-line bg-surface min-h-0 max-[820px]:w-[86vw]"
      }
      aria-label={title}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="grid size-6 place-items-center rounded-md bg-picked">
          <Sparkles className="size-3.5 text-ink-soft" />
        </span>
        <h2 className="text-[13.5px] font-semibold text-ink">{title}</h2>

        <button
          type="button"
          onClick={onReset}
          disabled={messages.length === 0}
          className="ml-auto flex items-center gap-1.5 rounded-md px-2 py-1 text-[12.5px] text-ink-soft hover:bg-picked disabled:opacity-40"
        >
          <MessageSquarePlus className="size-3.5" />
          New chat
        </button>
        {/*
         * Two arrows, pointing the way the panel goes. Not an `×`: the panel is
         * folded into a rail rather than dismissed, so the icon says "collapse"
         * and the way back stays visible on the board's right edge.
         */}
        {!fluid && onMinimize && (
          <button
            type="button"
            onClick={onMinimize}
            className="rounded-md p-1 text-ink-faint hover:bg-picked hover:text-ink"
            aria-label="Minimize orchestrator"
            title="Minimize"
          >
            <ChevronsRight className="size-4" />
          </button>
        )}
      </header>

      <RepoStrip repo={repo} />

      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          data-chat-scroller=""
          onScroll={onScrollerScroll}
          className="h-full overflow-y-auto"
        >
          {messages.length === 0 && !plan && !busy ? (
            <EmptyState onStart={() => input.current?.focus()} action={emptyStateAction} />
          ) : (
            <div
              data-chat-column={fluid || undefined}
              className={
                fluid ? "mx-auto w-full max-w-3xl space-y-5 px-4 py-8" : "space-y-5 px-3 py-5"
              }
            >
              {messages.map((message, index) => (
                <Turn key={index} message={message} />
              ))}

              {busy && <Working indexing={Boolean(repo?.indexing)} status={status} />}

              {error && (
                <p className="flex items-start gap-2 rounded-md border border-danger-line bg-danger-soft px-2.5 py-2 text-[12.5px] text-danger-ink">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                  {error}
                </p>
              )}
            </div>
          )}
        </div>
        {!following && (
          <button
            type="button"
            data-chat-jump=""
            onClick={jumpToLatest}
            className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-ink shadow-md hover:bg-picked"
          >
            <ArrowDown className="size-3.5" />
            Latest
          </button>
        )}
      </div>

      {!chatMode && questions.length > 0 && (
        <div className="shrink-0 border-t border-line bg-canvas p-2.5">
          {/*
           * Keyed by the questions themselves: a new turn can reuse q1 for a
           * different decision, and a stale highlight would answer the old one.
           */}
          <PlanningQuestions
            key={JSON.stringify(questions)}
            questions={questions}
            onAnswer={(text, answers) => onSend(text, answers)}
            onSkip={() => onSend(SKIP_ANSWER)}
          />
        </div>
      )}

      {queued.length > 0 && (
        <div
          aria-label="Queued follow-ups"
          className="max-h-28 shrink-0 overflow-y-auto border-t border-line bg-canvas px-3 py-2"
        >
          <div className={fluid ? "mx-auto w-full max-w-3xl" : undefined}>
            <p className="pb-1 text-[11px] font-medium text-ink-faint">
              Queued — sends when the current turn settles
            </p>
            <ul className="space-y-1">
              {queued.map((item, index) => (
                <li
                  key={`${index}-${item.slice(0, 24)}`}
                  className="flex items-center gap-2 rounded-md border border-line bg-surface px-2 py-1 text-[12.5px] text-ink-soft"
                >
                  <span className="min-w-0 flex-1 truncate">{item}</span>
                  <button
                    type="button"
                    aria-label={`Remove queued message: ${item}`}
                    onClick={() => setQueued((current) => current.filter((_, i) => i !== index))}
                    className="grid size-5 shrink-0 place-items-center rounded text-ink-faint hover:bg-picked hover:text-ink"
                  >
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <footer className="shrink-0 border-t border-line p-2.5">
        <div
          data-chat-column={fluid || undefined}
          className={fluid ? "mx-auto w-full max-w-3xl" : undefined}
        >
          {controls && !fluid && (
            <div className="flex flex-wrap items-center gap-2 px-1 pb-2">{controls}</div>
          )}
          <div
            data-composer-box=""
            className={
              fluid
                ? "rounded-[20px] border border-line bg-surface p-2 transition-colors focus-within:border-ink-faint"
                : "rounded-2xl border border-line bg-surface p-2 transition-colors focus-within:border-ink-faint"
            }
          >
            <textarea
              ref={input}
              disabled={composerDisabled}
              maxLength={MAX_MESSAGE_CHARS}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  send();
                }
              }}
              rows={2}
              placeholder={
                composerDisabled
                  ? "Read-only while the board is unreachable"
                  : plan?.questions?.length
                    ? "Answer the questions…"
                    : "Tell me what should be built…"
              }
              className={
                fluid
                  ? "w-full resize-none bg-transparent px-3 pt-2 text-[13.5px] text-ink outline-none placeholder:text-ink-faint"
                  : "w-full resize-none bg-transparent px-1 py-1 text-[13.5px] text-ink outline-none placeholder:text-ink-faint"
              }
            />
            <div className="flex flex-wrap items-center gap-2 px-1.5 pt-1.5">
              {fluid ? (
                controls
              ) : (
                <>
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-picked px-1.5 py-0.5 text-[11px] font-medium text-ink-soft">
                    {repo?.name ?? "repo"}
                  </span>
                  <span className="min-w-0 truncate text-[11.5px] text-ink-faint">
                    Enter to send · Shift+Enter for a new line
                  </span>
                </>
              )}
              {!fluid && charCounter}

              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                {fluid && charCounter}
                {!chatMode && (
                  <DraftsButton
                    count={cards.length}
                    unseen={unseen}
                    version={draftSignature}
                    onOpen={() => setReviewing(true)}
                  />
                )}
                <button
                  type="button"
                  onClick={send}
                  disabled={!draft.trim() || composerDisabled}
                  aria-label={busy && draft.trim() ? "Queue follow-up" : "Send"}
                  title={busy && draft.trim() ? "Queue follow-up" : undefined}
                  className={
                    fluid
                      ? "grid h-7 w-8 shrink-0 place-items-center rounded-lg bg-ink text-on-ink disabled:opacity-30"
                      : "grid size-7 place-items-center rounded-full bg-ink text-on-ink disabled:opacity-30"
                  }
                >
                  {busy && !draft.trim() ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <ArrowUp className="size-4" />
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      </footer>

      {reviewing && cards.length > 0 && (
        <DraftReview
          cards={cards}
          checked={checked}
          gapped={gapped}
          saving={saving}
          onToggle={(id) =>
            setChecked((current) => {
              const next = new Set(current);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })
          }
          onChange={edit}
          onRemove={remove}
          onConfirm={async () => {
            setSaving(true);
            try {
              await onConfirm(cards.map((card) => ({ card, checked: checked.has(card.id) })));
            } finally {
              setSaving(false);
            }
          }}
          onClose={close}
        />
      )}
    </aside>
  );
}

/**
 * The draft list as a dialog: over the board, over the panel, and gone the
 * moment it is dismissed. Esc and the close button both land you back in the
 * composer, which is the thing #22 was trying to protect.
 */
export function DraftReview({
  cards,
  checked,
  gapped,
  saving,
  onToggle,
  onChange,
  onRemove,
  onConfirm,
  onClose,
}: {
  cards: DraftCard[];
  checked: Set<string>;
  gapped: number;
  saving: boolean;
  onToggle: (id: string) => void;
  onChange: (index: number, patch: Partial<DraftCard>) => void;
  onRemove: (index: number) => void;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  // Focus goes in, and comes back to the counter that opened it: a dialog that
  // drops focus on the floor makes the keyboard user start over from the top.
  useEffect(() => {
    opener.current = document.activeElement;
    panel.current?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center glass-scrim p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="draft-review-title"
        tabIndex={-1}
        className="flex max-h-[84vh] w-full max-w-[720px] flex-col rounded-xl border border-line glass-pop outline-none"
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
          <h2 id="draft-review-title" className="text-[14px] font-semibold text-ink">
            Review the plan
          </h2>
          <span className="text-[12px] text-ink-faint">
            {cards.length} card{cards.length === 1 ? "" : "s"}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto grid size-7 place-items-center rounded-md text-ink-faint hover:bg-picked hover:text-ink"
            aria-label="Close review"
          >
            <X className="size-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
          <p className="px-1 text-[12px] leading-snug text-ink-faint">
            {gapped > 0
              ? `${gapped} card${gapped === 1 ? "" : "s"} still missing a field — fix it here before running.`
              : "Edit anything before you confirm. Ticked cards go to Todo and start; the rest are kept as drafts."}
          </p>

          {cards.map((card, index) => (
            <CardRow
              key={card.id || index}
              card={card}
              checked={checked.has(card.id)}
              gaps={checkSpecGaps(card)}
              onToggle={() => onToggle(card.id)}
              onChange={(patch) => onChange(index, patch)}
              onRemove={() => onRemove(index)}
            />
          ))}
        </div>

        <footer className="flex shrink-0 items-center gap-2 border-t border-line p-3">
          <span className="text-[12.5px] text-ink-faint">
            {checked.size} of {cards.length} selected
            {gapped > 0 && checked.size === 0 ? " · fix gaps to select" : ""}
          </span>
          <button
            type="button"
            disabled={saving || checked.size === 0}
            onClick={() => void onConfirm()}
            className="ml-auto rounded-md bg-ink px-3 py-1.5 text-[13px] font-medium text-on-ink disabled:opacity-40"
          >
            {saving ? "Creating…" : `Confirm ${checked.size || ""}`.trim()}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function EmptyState({ onStart, action }: { onStart: () => void; action?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-8 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-picked">
        <Sparkles className="size-6 text-ink-soft" />
      </span>
      <h3 className="mt-4 text-[16px] font-semibold text-ink">Hand me a goal</h3>
      <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">
        I read the repo, ask what I need, and draft tickets you can edit before anything runs.
      </p>
      {action ?? (
        <button
          type="button"
          onClick={onStart}
          className="mt-4 rounded-full border border-line px-3.5 py-1.5 text-[13px] font-medium text-ink hover:bg-picked"
        >
          Describe what to build
        </button>
      )}
    </div>
  );
}

/**
 * The repo map's state, always visible: ready with a timestamp, or working.
 * A 100ms job deserves a line of text, not a modal or a toast.
 */
function RepoStrip({ repo }: { repo: RepoStatus | null }) {
  const indexing = Boolean(repo?.indexing);
  // Fast while a build is running, slow enough to be free once it is done.
  const now = useNow(indexing ? 1000 : 15_000);
  const startedAt = useRef<number | null>(null);

  if (indexing && startedAt.current === null) startedAt.current = Date.now();
  if (!indexing) startedAt.current = null;

  if (!repo) return null;

  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-canvas px-3 py-1.5 text-[11.5px] text-ink-faint">
      {indexing ? (
        <>
          <Loader2 className="size-3 animate-spin" />
          Indexing the repo…
          {startedAt.current !== null && (
            <span className="tabular-nums">{Math.round((now - startedAt.current) / 1000)}s</span>
          )}
        </>
      ) : repo.index ? (
        <>
          <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
          {repo.index.file_count} files indexed · {ago(repo.index.indexed_at, now)}
        </>
      ) : (
        "Repo not indexed yet"
      )}
    </div>
  );
}

function ago(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86_400)}d ago`;
}

/**
 * The way into the drafts. The word matters: the planner tells the person to
 * look at the drafts icon, so the button has to say "Drafts" rather than leaving
 * them to guess what a list glyph and a number mean.
 *
 * An arrival pulses once so a person looking elsewhere notices it, then the
 * button goes still and the dot carries the state. The pulse is keyed by the
 * draft set: React remounts the ring for a new arrival, and a rerender for any
 * other reason leaves the finished animation finished instead of looping it.
 */
/**
 * The questions this turn cannot decide. Each option carries its own cost, and
 * a recommendation says where it came from: repo evidence, or the model's taste.
 * Answering all of them is one turn, because a form of three submits is a form.
 */
export function PlanningQuestions({
  questions,
  onAnswer,
  onSkip,
}: {
  questions: PlanningQuestion[];
  onAnswer: (text: string, answers: PlanAnswer[]) => void;
  onSkip: () => void;
}) {
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const payload = answerPayload(questions, chosen);
  const enough = payload.answers.length > 0;

  return (
    <section aria-label="Questions" className="space-y-2.5">
      {questions.map((question) => (
        <div key={question.id} className="space-y-1">
          <p className="px-0.5 text-[12.5px] font-medium text-ink">{question.text}</p>
          <p className="px-0.5 text-[11px] text-ink-faint">
            {question.derived && question.evidence ? question.evidence : "my guess, not the repo"}
          </p>
          <div className="space-y-1 pt-0.5">
            {question.options.map((option) => {
              const picked = chosen[question.id] === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={picked}
                  onClick={() => setChosen((current) => ({ ...current, [question.id]: option.id }))}
                  className={cn(
                    "block w-full rounded-md border bg-surface px-2 py-1.5 text-left transition-colors",
                    picked ? "border-ink-faint" : "border-line hover:border-ink-faint",
                  )}
                >
                  <span className="flex items-center gap-1.5 text-[12.5px] text-ink">
                    {option.label}
                    {option.recommended && (
                      <span className="rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-ink-soft">
                        Recommended
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-ink-faint">
                    {option.cost}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ))}

      <div className="flex items-center gap-2 pt-0.5">
        <button
          type="button"
          disabled={!enough}
          onClick={() => onAnswer(payload.text, payload.answers)}
          className="rounded-md bg-ink px-2.5 py-1 text-[12px] font-medium text-on-ink disabled:opacity-30"
        >
          Send answers
        </button>
        <button
          type="button"
          onClick={onSkip}
          className="rounded-md px-2 py-1 text-[12px] text-ink-soft hover:bg-picked"
        >
          {SKIP_ANSWER}
        </button>
      </div>
    </section>
  );
}

export function DraftsButton({
  count,
  unseen,
  version,
  onOpen,
}: {
  count: number;
  unseen: boolean;
  /** Changes when the draft set changes; a new value restarts the one pulse. */
  version?: string;
  onOpen: () => void;
}) {
  if (count === 0) return null;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="relative flex items-center gap-1 rounded-full border border-line px-2 py-1 text-[11.5px] font-medium text-ink-soft hover:bg-picked hover:text-ink"
      aria-label={`Review ${count} draft${count === 1 ? "" : "s"}`}
      title="Review drafts"
      data-unseen={unseen ? "true" : undefined}
    >
      <ListChecks className="size-3.5" />
      Drafts
      <span className="tabular-nums">{count}</span>
      {unseen && (
        <>
          <span
            key={version}
            className="drafts-pulse pointer-events-none absolute inset-0 rounded-full"
            aria-hidden
          />
          <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-ink" aria-hidden />
        </>
      )}
    </button>
  );
}

/**
 * One bubble in the transcript, and it belongs to the person. The planner's
 * turn is prose on the panel surface: it is writing a spec, not texting, and
 * at 400px wide a bubble around it only steals measure.
 */
export function Turn({ message }: { message: ChatMessage }) {
  // A note is a record, not speech: it sits between turns like a divider, with
  // no bubble and no side. The transcript survives reloads; this is how a
  // handoff looks when it comes back.
  if (message.kind === "note") {
    return (
      <div
        className="flex items-center gap-2 py-0.5 text-[11.5px] leading-snug text-ink-faint"
        role="note"
        data-kind="note"
      >
        <span className="h-px flex-1 bg-line" aria-hidden />
        <p className="max-w-[85%] whitespace-pre-wrap text-center">{message.content}</p>
        <span className="h-px flex-1 bg-line" aria-hidden />
      </div>
    );
  }

  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-picked px-3 py-2 text-[13px] leading-relaxed text-ink">
          {message.content}
        </p>
      </div>
    );
  }

  const worked = message.durationMs ? workedFor(message.durationMs) : null;
  const failed = message.actions?.filter((action) => action.isError).length ?? 0;
  return (
    <div className="space-y-1.5 text-[13px] leading-relaxed">
      <Markdown text={message.content} />
      {message.actions && message.actions.length > 0 && (
        <details className="group text-[12px] text-ink-faint">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 hover:text-ink-soft [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
            {message.actions.length} tool calls
            {failed > 0 && <span className="text-danger-ink">· {failed} failed</span>}
          </summary>
          <ul className="mt-1 space-y-0.5 pl-5">
            {message.actions.map((action, index) => (
              <li key={index} className={action.isError ? "text-danger-ink" : undefined}>
                {action.label}
              </li>
            ))}
          </ul>
        </details>
      )}
      {worked && <p className="text-[11px] text-ink-faint">Worked for {worked}</p>}
    </div>
  );
}

/** Within `threshold` px of the bottom counts as following the tail. */
export function isNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  threshold = 80,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

/** pi-gui's turn footer: `45s`, `1m 6s`, `2m 3s` — compact enough to sit under prose. */
function workedFor(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

/**
 * What the turn is doing, in the turn where it happens. Every label here comes
 * from a tool event the harness actually emitted: "Planning with the repo map"
 * was a phase nobody could observe, and after the planner learned to search it
 * was usually wrong. The seconds count the turn, not the label, so a long turn
 * reads as long instead of as chatter.
 */
function Working({ indexing, status }: { indexing: boolean; status: TurnStatus | null }) {
  // The same line and the same trace the new-task wizard shows: one turn,
  // reported one way.
  return (
    <div className="space-y-1">
      <TurnLine status={status} indexing={indexing} />
      <ActionList actions={status?.actions} />
    </div>
  );
}

export function CardRow({
  card,
  checked,
  gaps,
  onToggle,
  onChange,
  onRemove,
}: {
  card: DraftCard;
  checked: boolean;
  gaps: string[];
  onToggle: () => void;
  onChange: (patch: Partial<DraftCard>) => void;
  onRemove: () => void;
}) {
  const blocked = gaps.length > 0;

  return (
    <div
      className={cn(
        "rounded-lg border bg-canvas px-2.5 py-2.5",
        checked ? "border-ink-faint" : "border-line",
        blocked && "border-dashed",
      )}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={checked}
          disabled={blocked}
          onChange={onToggle}
          aria-label={`Run ${card.title || "this card"}`}
          className="mt-1.5 size-3.5 accent-black"
        />
        <div className="min-w-0 flex-1 space-y-2">
          {/*
           * The same page the wizard draws: a title, a goal, a rule and headed
           * sections. The tick, the drop control and the two boxes below belong
           * to this dialog rather than to the spec, so they stay put.
           */}
          <SpecDocument card={card} onChange={onChange} />

          {blocked && (
            <p className="rounded border border-dashed border-line-strong bg-surface px-2 py-1 text-[12px] text-ink-soft">
              Can't run yet — missing {gaps.join(", ")}.
            </p>
          )}

          {card.rationale && (
            <p className="text-[12px] leading-snug text-ink-faint">{card.rationale}</p>
          )}

          {/*
           * What the person answered and what the agent guessed are different
           * things, so they are drawn differently: a decision is settled and
           * needs no second look, an assumption is the reason to look at all.
           */}
          {card.decided.length > 0 && (
            <div className="rounded border border-line bg-surface px-2 py-1.5">
              <p className="text-[11.5px] font-medium text-ink-soft">You chose</p>
              <ul className="mt-0.5 space-y-0.5 text-[12px] leading-snug text-ink-soft">
                {card.decided.map((entry, index) => (
                  <li key={`${entry}-${index}`}>{entry}</li>
                ))}
              </ul>
            </div>
          )}

          {card.assumed.length > 0 && (
            <div className="rounded border border-warning-line bg-warning-soft px-2 py-1.5">
              <p className="text-[11.5px] font-medium text-warning-ink">Decided for you</p>
              <ul className="mt-0.5 space-y-0.5 text-[12px] leading-snug text-warning-ink">
                {card.assumed.map((assumption) => (
                  <li key={assumption}>{assumption}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onRemove}
          className="grid size-6 shrink-0 place-items-center rounded-md text-ink-faint hover:bg-picked hover:text-ink"
          aria-label={`Drop ${card.title || "this card"}`}
          title="Drop this card"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
