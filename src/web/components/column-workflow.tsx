import { useEffect, useRef, useState } from "react";
import { NotebookPen, X } from "lucide-react";

import { MAX_MESSAGE_CHARS } from "../../limits.js";
import type { WorkflowColumn } from "../lib/api";

/**
 * The standing instructions for one column.
 *
 * This is config, not a card field: the text is written once and every run
 * started from the column receives it, which is what makes it different from a
 * per-ticket prompt (banned in docs/design-notes.md §11). A blank save clears
 * it, and the copy says so, because "empty" has to be a real choice rather than
 * a field someone forgot to fill in.
 */
export function ColumnWorkflowDialog({
  column,
  label,
  text,
  onSave,
  onClose,
}: {
  column: WorkflowColumn;
  /** The column's display name, which is also what the prompt calls it. */
  label: string;
  /** What is saved now, so reopening shows the same text. */
  text: string;
  /** Resolves with what the server stored; blank means the prompt is gone. */
  onSave: (prompt: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    field.current?.focus();
  }, []);

  // Escape leaves without saving. The backdrop does the same, so a half-typed
  // instruction never becomes a change nobody asked for.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "could not save the workflow");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[rgb(16_18_25/0.28)] p-4 pt-[14vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${label} workflow`}
        data-column={column}
        className="flex max-h-[72vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xl"
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
          <span className="grid size-6 place-items-center rounded-md bg-[#f1f1f3]">
            <NotebookPen className="size-3.5 text-ink-soft" />
          </span>
          <h2 className="text-[13.5px] font-semibold text-ink">{label} workflow</h2>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto grid size-7 place-items-center rounded-md text-ink-faint hover:bg-[#f1f1f3] hover:text-ink"
            aria-label={`Close ${label} workflow`}
          >
            <X className="size-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <p className="text-[12.5px] leading-snug text-ink-soft">
            Standing instructions for every agent run started from this column. The ticket still
            comes from the card; this is where the rules you would otherwise repeat go.
          </p>
          <textarea
            ref={field}
            autoFocus
            rows={8}
            value={draft}
            maxLength={MAX_MESSAGE_CHARS}
            aria-label={`${label} instructions`}
            placeholder="Run pnpm check before reporting. Leave the lockfile alone unless the dependency changed."
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void save();
              }
            }}
            className="mt-2 w-full resize-none rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-[12.5px] leading-relaxed text-ink outline-none focus:border-line-strong"
          />
          <div className="mt-1 flex items-center gap-2 text-[11.5px] text-ink-faint">
            <span>Leave it empty to use the board&apos;s own instructions only.</span>
            <span className="ml-auto tabular-nums">
              {draft.length}/{MAX_MESSAGE_CHARS}
            </span>
          </div>
          {error && (
            <p className="mt-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-[12.5px] text-red-800">
              {error}
            </p>
          )}
        </div>

        <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2.5">
          <span className="text-[11.5px] text-ink-faint">
            {text.trim() ? "Saved instructions are live for the next run." : "Nothing saved yet."}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded-md px-2.5 py-1.5 text-[12.5px] text-ink-soft hover:bg-[#f1f1f3]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void save()}
            className="rounded-md bg-ink px-3 py-1.5 text-[13px] font-medium text-white disabled:opacity-30"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </footer>
      </div>
    </div>
  );
}
