import { useEffect, useState } from "react";
import { AlertCircle, Loader2, Sparkles, X } from "lucide-react";
import type { ChatMessage, DraftCard, Plan } from "../../orchestrator/types.js";
import { checkSpecGaps } from "../lib/api";
import { cn } from "../lib/utils";

/**
 * Two phases in one dialog: ask the orchestrator, then review what it drafted.
 *
 * The checkbox is permission to run, so the card next to it has to show what
 * would run — spec, files, and the assumptions the agent made. Unticking a card
 * keeps it as a draft rather than throwing it away: "not yet" is not "no".
 */
export function PlanDialog({
  messages,
  plan,
  busy,
  error,
  onSend,
  onConfirm,
  onClose,
}: {
  messages: ChatMessage[];
  plan: Plan | null;
  busy: boolean;
  error: string | null;
  onSend: (text: string) => void;
  onConfirm: (cards: { card: DraftCard; checked: boolean }[]) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [cards, setCards] = useState<DraftCard[]>([]);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);

  // A new plan replaces the editable copy.
  useEffect(() => {
    setCards(plan?.cards ?? []);
    setChecked(new Set());
  }, [plan]);

  const reviewing = cards.length > 0;
  const ready = cards.filter(
    (card, index) => checked.has(index) && checkSpecGaps(card).length === 0,
  );

  const send = () => {
    const text = draft.trim();
    if (!text || busy) return;
    setDraft("");
    onSend(text);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 p-4 pt-[6vh]">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-xl border border-line bg-canvas shadow-xl">
        <header className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
          <Sparkles className="size-4 text-ink-faint" />
          <h2 className="text-[15px] font-semibold text-ink">
            {reviewing ? "Review the plan" : "Plan with the orchestrator"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded-md p-1 text-ink-faint hover:bg-[#f1f1f3] hover:text-ink"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {error && (
            <p className="mb-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              {error}
            </p>
          )}

          {plan?.reply && !reviewing && (
            <p className="mb-3 whitespace-pre-wrap text-[14px] leading-relaxed text-ink-soft">
              {plan.reply}
            </p>
          )}

          {reviewing ? (
            <div className="space-y-3">
              {cards.map((card, index) => (
                <CardRow
                  key={index}
                  card={card}
                  checked={checked.has(index)}
                  gaps={checkSpecGaps(card)}
                  onToggle={() =>
                    setChecked((current) => {
                      const next = new Set(current);
                      if (next.has(index)) next.delete(index);
                      else next.add(index);
                      return next;
                    })
                  }
                  onChange={(patch) =>
                    setCards((current) =>
                      current.map((item, i) => (i === index ? { ...item, ...patch } : item)),
                    )
                  }
                />
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              {plan?.questions?.length ? (
                <ul className="space-y-1.5 rounded-md border border-line bg-surface p-3 text-[14px] text-ink-soft">
                  {plan.questions.map((question) => (
                    <li key={question} className="flex gap-2">
                      <span className="text-ink-faint">•</span>
                      {question}
                    </li>
                  ))}
                </ul>
              ) : null}

              {messages.length === 0 && (
                <p className="text-[14px] text-ink-soft">
                  Describe what you want built. The orchestrator reads the repo first, then drafts
                  tickets you can edit before anything runs.
                </p>
              )}
            </div>
          )}
        </div>

        <footer className="shrink-0 border-t border-line p-3">
          {reviewing ? (
            <div className="flex items-center gap-2">
              <span className="text-[13px] text-ink-faint">
                {checked.size} of {cards.length} selected
              </span>
              <button
                type="button"
                disabled={saving || checked.size === 0}
                onClick={async () => {
                  setSaving(true);
                  try {
                    await onConfirm(
                      cards.map((card, index) => ({ card, checked: checked.has(index) })),
                    );
                  } finally {
                    setSaving(false);
                  }
                }}
                className="ml-auto rounded-md bg-ink px-3 py-1.5 text-[13.5px] font-medium text-white disabled:opacity-40"
              >
                {saving ? "Creating…" : `Confirm ${checked.size || ""}`.trim()}
              </button>
              <span className="text-[12.5px] text-ink-faint">
                {ready.length === checked.size ? "" : "· cards with gaps stay drafts"}
              </span>
            </div>
          ) : (
            <div className="flex items-end gap-2">
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) send();
                }}
                rows={2}
                placeholder={
                  plan?.questions?.length ? "Answer the questions…" : "What should be built?"
                }
                className="min-h-[44px] flex-1 resize-y rounded-md border border-line bg-surface px-3 py-2 text-[14px] text-ink outline-none focus:border-ink-faint"
              />
              <button
                type="button"
                onClick={send}
                disabled={busy || !draft.trim()}
                className="flex items-center gap-1.5 rounded-md bg-ink px-3 py-2 text-[13.5px] font-medium text-white disabled:opacity-40"
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {busy ? "Reading the repo…" : "Plan"}
              </button>
            </div>
          )}
        </footer>
      </div>
    </div>
  );
}

function CardRow({
  card,
  checked,
  gaps,
  onToggle,
  onChange,
}: {
  card: DraftCard;
  checked: boolean;
  gaps: string[];
  onToggle: () => void;
  onChange: (patch: Partial<DraftCard>) => void;
}) {
  const blocked = gaps.length > 0;

  return (
    <div
      className={cn(
        "rounded-lg border bg-surface p-3",
        checked ? "border-ink-faint" : "border-line",
        blocked && "border-dashed",
      )}
    >
      <div className="flex items-start gap-2.5">
        <input
          type="checkbox"
          checked={checked}
          disabled={blocked}
          onChange={onToggle}
          className="mt-1 size-4 accent-black"
        />
        <div className="min-w-0 flex-1 space-y-2">
          <Field value={card.title} onChange={(title) => onChange({ title })} size="title" />

          <p className="text-[12.5px] text-ink-faint">{card.rationale}</p>

          {blocked && (
            <p className="rounded border border-dashed border-line-strong bg-[#fafafb] px-2 py-1 text-[12.5px] text-ink-soft">
              Can't run yet — missing {gaps.join(", ")}.
            </p>
          )}

          <Field label="Goal" value={card.goal} onChange={(goal) => onChange({ goal })} />
          <Field
            label="Out of scope"
            value={card.out_of_scope}
            onChange={(out_of_scope) => onChange({ out_of_scope })}
            multiline
          />
          <Field
            label="Acceptance"
            value={card.acceptance}
            onChange={(acceptance) => onChange({ acceptance })}
            multiline
          />
          <Field
            label="Likely files"
            value={card.likely_files.join(", ")}
            onChange={(value) =>
              onChange({
                likely_files: value
                  .split(",")
                  .map((file) => file.trim())
                  .filter(Boolean),
              })
            }
          />

          {card.assumed.length > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5">
              <p className="text-[12px] font-medium text-amber-900">Decided for you</p>
              <ul className="mt-0.5 space-y-0.5 text-[12.5px] text-amber-900">
                {card.assumed.map((assumption) => (
                  <li key={assumption}>{assumption}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  multiline,
  size,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  size?: "title";
}) {
  const shared =
    "w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-ink outline-none hover:border-line focus:border-ink-faint focus:bg-white";

  return (
    <label className="block">
      {label && (
        <span className="px-1.5 text-[11.5px] font-medium uppercase tracking-wide text-ink-faint">
          {label}
        </span>
      )}
      {multiline ? (
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={2}
          className={cn(shared, "resize-y text-[13.5px]")}
        />
      ) : (
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={cn(shared, size === "title" ? "text-[15px] font-semibold" : "text-[13.5px]")}
        />
      )}
    </label>
  );
}
