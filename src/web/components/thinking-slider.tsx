import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

import { THINKING_LEVELS, type ThinkingLevel } from "../../run/thinking.js";
import { cn } from "../lib/utils";

const label = (level: ThinkingLevel): string => level.charAt(0).toUpperCase() + level.slice(1);

/**
 * A Codex-shaped effort control: one chip, a short list of levels.
 *
 * This is the planner's effort for the turns of one capture, not the run's.
 * The run reads its own profile; mixing the two would make a control here look
 * like it changes the developer's thinking, which it does not.
 *
 * The levels are a list, not a slider: seven steps is few enough to name, and a
 * named row is a target the person can hit without reading a scale. The list
 * opens upward because the chip sits on the dialog's footer, where anything
 * below it would be clipped.
 */
export function ThinkingSlider({
  value,
  defaultValue = "high",
  onChange,
  disabled = false,
  subject = "Planner",
  direction = "up",
  className,
}: {
  value: ThinkingLevel;
  /** Reset target: the board's saved planner default. */
  defaultValue?: ThinkingLevel;
  onChange: (level: ThinkingLevel) => void;
  disabled?: boolean;
  /**
   * Whose effort this is. The footer chip is the planner's; a card's chip is
   * the run's, which is the one place this control does reach the developer.
   */
  subject?: string;
  /** A footer chip opens upward; a chip inside a scrolling sheet opens down. */
  direction?: "up" | "down";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // A list that stays open while the dialog scrolls under it is a stray card.
  // Close on an outside press and on Escape, the two ways a popover should go.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /** A choice is one call and one close: the list is the last thing it affects. */
  const choose = (level: ThinkingLevel) => {
    onChange(level);
    setOpen(false);
  };

  return (
    <div ref={root} className={cn("relative", className)}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${subject} effort: ${label(value)}`}
        data-thinking={value}
        className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-soft hover:bg-picked disabled:opacity-30"
      >
        <span className="text-ink-faint">Effort</span>
        {label(value)}
        <ChevronDown className="size-3.5 text-ink-faint" strokeWidth={2} />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={`${subject} effort`}
          // Opens away from the edge it would be clipped by, and scrolls instead
          // of growing past the dialog.
          className={cn(
            "absolute left-0 z-30 max-h-60 w-40 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-[0_12px_30px_-16px_rgb(0_0_0_/_0.35)]",
            direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          {THINKING_LEVELS.map((level) => {
            const picked = level === value;
            return (
              <button
                key={level}
                type="button"
                role="menuitemradio"
                aria-checked={picked}
                onClick={() => choose(level)}
                className={cn(
                  "flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[12.5px] transition-colors",
                  picked
                    ? "bg-picked font-medium text-ink"
                    : "text-ink-soft hover:bg-muted hover:text-ink",
                )}
              >
                {label(level)}
                {picked && <Check className="size-3.5 text-ink-soft" strokeWidth={2} />}
              </button>
            );
          })}

          <div role="separator" className="my-1 border-t border-line" />

          {/* The board's saved default is the way back; naming it says what it is. */}
          <button
            type="button"
            aria-label={`Reset to ${label(defaultValue)}`}
            onClick={() => choose(defaultValue)}
            className="flex w-full items-center rounded-md px-2 py-1 text-left text-[12px] text-ink-faint transition-colors hover:bg-muted hover:text-ink-soft"
          >
            Reset to {label(defaultValue)}
          </button>
        </div>
      )}
    </div>
  );
}
