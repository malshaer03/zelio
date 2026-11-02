import { useState } from "react";
import { CornerDownLeft, Plus } from "lucide-react";

/**
 * Capture costs one line. There is no second field on purpose: a title is
 * enough to start the planner, and every field added here is a reason to write
 * the task down later instead of now. The spec is the planner's job, the gate is
 * the drafts dialog's job, and this is neither.
 */
export function NewTaskDialog({
  onSubmit,
  onClose,
}: {
  onSubmit: (title: string) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");

  const submit = () => {
    const text = title.trim();
    if (!text) return;
    onSubmit(text);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/20 p-4 pt-[16vh]"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New task"
        className="w-full max-w-lg overflow-hidden rounded-xl border border-line bg-surface shadow-xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <label className="flex items-center gap-2 px-3.5 py-3">
            <Plus className="size-4 shrink-0 text-ink-faint" />
            <input
              autoFocus
              value={title}
              maxLength={120}
              aria-label="Task title"
              placeholder="What needs doing?"
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  onClose();
                }
              }}
              className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-faint"
            />
          </label>
          <div className="flex items-center gap-1.5 border-t border-line px-3.5 py-2 text-[11.5px] text-ink-faint">
            <CornerDownLeft className="size-3.5" />
            Enter to draft · Esc to cancel
            <span className="ml-auto hidden sm:inline">
              The planner asks at most three questions.
            </span>
          </div>
        </form>
      </div>
    </div>
  );
}
