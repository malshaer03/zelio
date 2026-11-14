import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { THINKING_LEVELS, type ThinkingLevel } from "../../run/thinking.js";

import { cn } from "../lib/utils";

/**
 * The model as a chip shows it: the part after a Pi provider prefix, because
 * `anthropic/claude-opus-5-5` does not fit a footer and the provider is in the
 * list anyway. An empty id is the harness's own default.
 */
export const modelLabel = (model: string): string =>
  model ? (model.split("/").pop() ?? model) : "Default";

/**
 * A chip and a short list of the models one harness printed, shaped like the
 * effort chip beside it.
 *
 * The empty row is the harness default, never a model of ours: picking it sends
 * no model, and the harness decides. A value the list does not contain — a
 * saved model the harness no longer prints, or discovery that failed — stays as
 * its own row, so the chip never claims a model nobody chose.
 */
export function ModelPicker({
  value,
  models,
  onChange,
  subject = "Planner",
  defaultLabel,
  disabled = false,
  direction = "up",
  className,
  effort,
  defaultEffort = "high",
  onEffortChange,
}: {
  /** The chosen model id; empty means the harness default. */
  value: string;
  /** What the harness printed for `--list-models`, possibly nothing. */
  models: readonly string[];
  onChange: (model: string) => void;
  /** Whose model this is, for the accessible name: the planner's or the run's. */
  subject?: string;
  /** What "Default" resolves to, when the board knows. */
  defaultLabel?: string;
  disabled?: boolean;
  /** A footer chip opens upward; a chip inside a scrolling sheet opens down. */
  direction?: "up" | "down";
  className?: string;
  effort?: ThinkingLevel;
  defaultEffort?: ThinkingLevel;
  onEffortChange?: (level: ThinkingLevel) => void;
}) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<"model" | "effort" | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) {
        setOpen(false);
        setSection(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setSection(null);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const choose = (model: string) => {
    onChange(model);
    setOpen(false);
    setSection(null);
  };

  const rows = ["", ...(value && !models.includes(value) ? [value] : []), ...models];
  const name = `${subject} model`;
  const shownModel = value || defaultLabel || "";

  return (
    <div ref={root} className={cn("relative", className)}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen((current) => !current);
          setSection(null);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${name}: ${shownModel || "default"}`}
        title={value || (defaultLabel ? `Inherited: ${defaultLabel}` : "Chosen by the harness")}
        data-model={value}
        className="flex max-w-[11rem] items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-soft hover:bg-picked disabled:opacity-30"
      >
        <span className="truncate">{shownModel ? modelLabel(shownModel) : "Harness choice"}</span>
        {!!effort && <span className="text-ink-faint">· {effort}</span>}
        <ChevronDown className="size-3.5 shrink-0 text-ink-faint" strokeWidth={2} />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={name}
          className={cn(
            "absolute left-0 z-30 max-h-60 w-64 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-[0_12px_30px_-16px_rgb(0_0_0_/_0.35)]",
            direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          {!section && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => setSection("model")}
                className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[12.5px] text-ink-soft hover:bg-muted"
              >
                Model <ChevronRight className="size-3.5" />
              </button>
              {effort && onEffortChange && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setSection("effort")}
                  className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[12.5px] text-ink-soft hover:bg-muted"
                >
                  Effort <span>{effort}</span>
                  <ChevronRight className="size-3.5" />
                </button>
              )}
            </>
          )}
          {section === "model" && (
            <>
              <button
                type="button"
                onClick={() => setSection(null)}
                className="w-full px-2 py-1 text-left text-[12px] text-ink-faint"
              >
                ‹ Model
              </button>
              {rows.map((model) => {
                const picked = model === value;
                return (
                  <button
                    key={model || "default"}
                    type="button"
                    role="menuitemradio"
                    aria-checked={picked}
                    data-model={model}
                    onClick={() => choose(model)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[12.5px] transition-colors",
                      picked
                        ? "bg-picked font-medium text-ink"
                        : "text-ink-soft hover:bg-muted hover:text-ink",
                    )}
                  >
                    <span className="truncate">
                      {model ||
                        (defaultLabel
                          ? `${modelLabel(defaultLabel)} · inherited`
                          : "Chosen by the harness")}
                    </span>
                    {picked && (
                      <Check className="size-3.5 shrink-0 text-ink-soft" strokeWidth={2} />
                    )}
                  </button>
                );
              })}
              {models.length === 0 && (
                <p className="px-2 py-1 text-[11.5px] leading-snug text-ink-faint">
                  No models available from this harness.
                </p>
              )}
            </>
          )}
          {section === "effort" && effort && onEffortChange && (
            <>
              <button
                type="button"
                onClick={() => setSection(null)}
                className="w-full px-2 py-1 text-left text-[12px] text-ink-faint"
              >
                ‹ Effort
              </button>
              <>
                <div role="separator" className="my-1 border-t border-line" />
                {THINKING_LEVELS.map((level) => (
                  <button
                    key={level}
                    type="button"
                    role="menuitemradio"
                    aria-checked={level === effort}
                    onClick={() => {
                      onEffortChange(level);
                      setOpen(false);
                      setSection(null);
                    }}
                    className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[12.5px] text-ink-soft hover:bg-muted"
                  >
                    {level.charAt(0).toUpperCase() + level.slice(1)}{" "}
                    {level === effort && <Check className="size-3.5" />}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label={`Reset to ${defaultEffort}`}
                  onClick={() => {
                    onEffortChange(defaultEffort);
                    setOpen(false);
                    setSection(null);
                  }}
                  className="px-2 py-1 text-[12px] text-ink-faint"
                >
                  Reset to {defaultEffort}
                </button>
              </>
            </>
          )}
        </div>
      )}
    </div>
  );
}
