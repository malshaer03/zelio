import { useEffect, useRef, useState } from "react";
import { ChevronDown, RotateCcw } from "lucide-react";

import { THINKING_LEVELS, type ThinkingLevel } from "../../run/thinking.js";
import { cn } from "../lib/utils";

const label = (level: ThinkingLevel): string => level.charAt(0).toUpperCase() + level.slice(1);

/**
 * A Codex-shaped effort control: one chip, a small panel, a slider.
 *
 * This is the planner's effort for the turns of one capture, not the run's.
 * The run reads its own profile; mixing the two would make a slider here look
 * like it changes the developer's thinking, which it does not.
 */
export function ThinkingSlider({
  value,
  defaultValue = "high",
  onChange,
  disabled = false,
  className,
}: {
  value: ThinkingLevel;
  /** Reset target: the board's saved planner default. */
  defaultValue?: ThinkingLevel;
  onChange: (level: ThinkingLevel) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const index = Math.max(0, THINKING_LEVELS.indexOf(value));
  const last = THINKING_LEVELS.length - 1;

  // A panel that stays open while the dialog scrolls under it is a stray card.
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

  return (
    <div ref={root} className={cn("relative", className)}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Planner effort: ${label(value)}`}
        data-thinking={value}
        className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-soft hover:bg-picked disabled:opacity-30"
      >
        <span className="text-ink-faint">Effort</span>
        {label(value)}
        <ChevronDown className="size-3.5 text-ink-faint" strokeWidth={2} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Planner effort"
          className="absolute bottom-full right-0 z-30 mb-2 w-64 rounded-xl border border-line bg-surface p-3 shadow-xl"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wide text-ink-faint uppercase">
              Planner effort
            </span>
            <button
              type="button"
              onClick={() => onChange(defaultValue)}
              aria-label="Reset to the board default"
              title={`Reset to ${label(defaultValue)}`}
              className="grid size-6 place-items-center rounded-md text-ink-faint hover:bg-picked hover:text-ink"
            >
              <RotateCcw className="size-3.5" />
            </button>
          </div>

          <p className="mt-2 text-center text-[16px] font-semibold text-ink">{label(value)}</p>
          <p className="text-center text-[11px] text-ink-faint">for this capture&apos;s turns</p>

          <input
            type="range"
            min={0}
            max={last}
            step={1}
            value={index}
            aria-label="Planner effort"
            onChange={(event) =>
              onChange(THINKING_LEVELS[Number(event.currentTarget.value)] ?? defaultValue)
            }
            className="mt-3 w-full accent-ink"
          />
          <div className="mt-1 flex justify-between text-[10px] text-ink-faint">
            <span>{label(THINKING_LEVELS[0]!)}</span>
            <span>{label(THINKING_LEVELS[last]!)}</span>
          </div>

          <p className="mt-2 border-t border-line pt-2 text-[10.5px] leading-snug text-ink-faint">
            Planning only. The ticket runs with its own profile.
          </p>
        </div>
      )}
    </div>
  );
}
