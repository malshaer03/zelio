import { Bell } from "lucide-react";

export interface AlertPromptProps {
  onEnable: () => void;
  onDismiss: () => void;
}

/**
 * Asked once when the paired phone opens the board. The bell keeps the same
 * Enable action for later, so declining here is never a dead end.
 */
export function AlertPrompt({ onEnable, onDismiss }: AlertPromptProps) {
  return (
    <div
      role="region"
      aria-label="Alerts"
      className="fixed inset-x-3 bottom-[calc(78px+env(safe-area-inset-bottom))] z-40 flex items-center gap-3 rounded-2xl border border-line bg-surface p-3 shadow-2xl"
    >
      <Bell className="size-4 shrink-0 text-ink-soft" strokeWidth={2} />
      <p className="min-w-0 flex-1 text-[12.5px] leading-snug text-ink">
        Get an alert when a card changes column
      </p>
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 text-[11.5px] font-medium text-ink-faint hover:text-ink-soft"
      >
        Not now
      </button>
      <button
        type="button"
        onClick={onEnable}
        className="shrink-0 rounded-lg bg-brand px-2.5 py-1.5 text-[11.5px] font-semibold text-white"
      >
        Enable alerts
      </button>
    </div>
  );
}
