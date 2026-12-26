import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { THINKING_LEVELS, type ThinkingLevel } from "../../run/thinking.js";
import { cn } from "../lib/utils";

const label = (level: ThinkingLevel): string => level.charAt(0).toUpperCase() + level.slice(1);

/** One line on what a stop costs, so the slider says more than a name. */
const HINTS: Record<ThinkingLevel, string> = {
  off: "No extended thinking. Fastest.",
  minimal: "Barely thinks before acting.",
  low: "Light thinking, quick turns.",
  medium: "Balanced thinking and speed.",
  high: "Thinks it through before acting.",
  xhigh: "Thinks longer. Slower turns.",
  max: "Thinks as long as it needs. Slowest.",
};

/**
 * The stops a harness really runs. Claude Code and Codex run `off` and
 * `minimal` as `low` (`claudeEffort`, codex-runtime `effort`), so offering them
 * there would be three stops that do the same thing. pi takes every level.
 */
export function effortLevelsFor(harness: string | undefined): readonly ThinkingLevel[] {
  return harness === "claude" || harness === "codex"
    ? THINKING_LEVELS.filter((level) => level !== "off" && level !== "minimal")
    : THINKING_LEVELS;
}

/** Four bars, filled in proportion to the level: the chip reads at a glance. */
function Gauge({ filled }: { filled: number }) {
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" aria-hidden="true">
      {[0, 1, 2, 3].map((bar) => (
        <rect
          key={bar}
          x={1 + bar * 3.75}
          y={11 - bar * 3}
          width="2.5"
          height={4 + bar * 3}
          rx="0.75"
          className={cn(
            "fill-current transition-opacity duration-200",
            bar < filled ? "opacity-100" : "opacity-25",
          )}
        />
      ))}
    </svg>
  );
}

/** Track geometry, in CSS pixels. The thumb travels inside the padding. */
const PAD = 3;
const THUMB = 20;
const CELL = 3;
const PITCH = 5;

/** Same in, same out: a cell's sparkle phase and threshold stay put between frames. */
const hash = (x: number, y: number): number => {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
};

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The slider's fill, drawn as a grid of small cells. Cells light up from the
 * left toward the thumb, denser, brighter and whiter the closer they are to
 * it, and twinkle faster the higher the effort. The fill eases between stops
 * instead of jumping. Without a 2D context (tests) or with reduced motion it
 * draws once per change and holds still.
 */
function DotTrack({ effort }: { effort: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const target = useRef(effort);
  const redraw = useRef<(() => void) | null>(null);
  target.current = effort;

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext?.("2d");
    if (!element || !context) return;
    const still = prefersReducedMotion();
    const styles = getComputedStyle(element);
    const accent = styles.getPropertyValue("--color-brand-soft-ink").trim() || "#8b7dff";
    const ink = styles.getPropertyValue("--color-ink").trim() || "#1e1e1e";
    // The hottest cells glow white on a dark theme; on a light one white would
    // vanish into the track, so they take the strong brand colour instead.
    const light = /^#[0-3]/.test(ink);
    const hot = light ? styles.getPropertyValue("--color-brand").trim() || "#5046e4" : "#ffffff";
    let shown = target.current;
    let frame = 0;
    let width = 0;
    let height = 0;

    const size = () => {
      const ratio = window.devicePixelRatio || 1;
      width = element.clientWidth;
      height = element.clientHeight;
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    const draw = (time: number) => {
      shown += (target.current - shown) * (still ? 1 : 0.18);
      context.clearRect(0, 0, width, height);
      const edge = PAD + THUMB / 2 + shown * (width - 2 * PAD - THUMB);
      const rows = Math.max(1, Math.floor((height - 2 * PAD + (PITCH - CELL)) / PITCH));
      const top = (height - (rows * PITCH - (PITCH - CELL))) / 2;
      const speed = 0.0015 + 0.004 * shown;
      for (let x = PAD + 4; x + CELL <= width - PAD - 2; x += PITCH) {
        const lit = x < edge - THUMB / 2 + 2;
        const reach = lit ? (x - PAD) / Math.max(1, edge - PAD) : 0;
        for (let row = 0; row < rows; row += 1) {
          const y = top + row * PITCH;
          const seed = hash(x, row);
          if (!lit || seed > Math.pow(reach, 1.1) * (0.75 + 0.25 * shown) + 0.08) {
            context.globalAlpha = 0.07;
            context.fillStyle = ink;
          } else {
            const twinkle = still ? 1 : 0.65 + 0.35 * Math.sin(time * speed + seed * 40);
            context.globalAlpha = Math.min(1, (0.25 + 0.75 * reach) * twinkle);
            context.fillStyle = reach > 0.6 && seed < reach - 0.3 ? hot : accent;
          }
          context.fillRect(x, y, CELL, CELL);
        }
      }
      context.globalAlpha = 1;
      // The twinkle needs every frame; a still track waits for the next change.
      if (!still) frame = requestAnimationFrame(draw);
    };

    const resize = () => {
      size();
      if (still) draw(0);
    };
    resize();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
    observer?.observe(element);
    if (!still) frame = requestAnimationFrame(draw);
    redraw.current = still ? () => draw(0) : null;
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      redraw.current = null;
    };
  }, []);

  // With motion off no loop is running, so a new stop needs one redraw.
  useEffect(() => {
    redraw.current?.();
  }, [effort]);

  return <canvas ref={canvas} className="absolute inset-0 size-full" aria-hidden="true" />;
}

/**
 * An effort control: a chip that opens a light popover with a slider of snap
 * stops.
 *
 * Effort is ordered (more is slower and more thorough), so the stops sit on one
 * scale from Faster to Smarter instead of a list. The track's fill is a grid of
 * cells (`DotTrack`) that lights up toward the thumb, so dragging right visibly
 * winds it up. The native range input sits on top for dragging, the keyboard
 * and screen readers. The popover springs from the chip, upward from a footer
 * and downward inside a scrolling sheet, so it is never clipped, and it is not
 * modal: the dialog behind stays usable.
 *
 * Whose effort it is depends on `subject`: the footer chip is the planner's for
 * this capture; a card's chip is the run's.
 */
export function ThinkingSlider({
  value,
  defaultValue = "high",
  onChange,
  levels = THINKING_LEVELS,
  disabled = false,
  subject = "Planner",
  direction = "up",
  className,
  ghost = false,
}: {
  value: ThinkingLevel;
  /** Reset target: the board's saved default. */
  defaultValue?: ThinkingLevel;
  onChange: (level: ThinkingLevel) => void;
  /** The stops to offer, in order; see `effortLevelsFor`. */
  levels?: readonly ThinkingLevel[];
  disabled?: boolean;
  subject?: string;
  direction?: "up" | "down";
  className?: string;
  /** Borderless chip for composers (pi-gui shape). */
  ghost?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLInputElement>(null);

  // A level the harness folds into another sits on the stop it runs as.
  const at = Math.max(0, levels.indexOf(value));
  const shown = levels[at] ?? value;
  const filled = Math.max(1, Math.ceil(((at + 1) / levels.length) * 4));
  const effort = levels.length > 1 ? at / (levels.length - 1) : 1;

  useEffect(() => {
    if (!open) return;
    track.current?.focus();
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  // Escape closes the popover and stops there, so it does not also dismiss the
  // dialog the chip sits in.
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation();
    setOpen(false);
  };

  const pick = (level: ThinkingLevel | undefined) => {
    if (level && level !== value) onChange(level);
  };

  return (
    <div ref={root} className={cn("relative", className)} onKeyDown={onKeyDown}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${subject} effort: ${label(shown)}`}
        title={`${subject} effort`}
        data-thinking={value}
        className={
          ghost
            ? "flex shrink-0 items-center gap-1.5 rounded-md border border-transparent px-1.5 py-1 text-[12px] font-medium text-ink-soft hover:bg-picked disabled:opacity-30"
            : "flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-soft hover:bg-picked disabled:opacity-30"
        }
      >
        <Gauge filled={filled} />
        {label(shown)}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`${subject} effort`}
          style={{ "--effort": effort } as CSSProperties}
          className={cn(
            "effort-pop absolute left-0 z-30 w-72 rounded-xl border border-line glass-pop px-3 pt-2.5 pb-2",
            direction === "up"
              ? "bottom-full mb-2 origin-bottom-left"
              : "top-full mt-2 origin-top-left",
          )}
        >
          <div className="flex items-baseline gap-1.5">
            <span className="text-[12.5px] font-medium text-ink-soft">{subject} effort</span>
            {/* Keyed by level so each change replays the small rise-in. */}
            <span key={shown} className="effort-swap effort-level text-[12.5px] font-semibold">
              {label(shown)}
            </span>
          </div>
          <p
            key={`${shown}-hint`}
            className="effort-swap text-[11.5px] leading-snug text-ink-faint"
          >
            {HINTS[shown]}
          </p>

          <div
            className="mt-2.5 flex justify-between text-[11px] font-medium text-ink-faint"
            aria-hidden="true"
          >
            <span>Faster</span>
            <span>Smarter</span>
          </div>
          <div className="effort-track relative mt-1 h-8 overflow-hidden rounded-lg">
            <DotTrack effort={effort} />
            <input
              ref={track}
              type="range"
              min={0}
              max={levels.length - 1}
              step={1}
              value={at}
              onChange={(event) => pick(levels[Number(event.target.value)])}
              aria-label={`${subject} effort`}
              aria-valuetext={label(shown)}
              data-levels={levels.join(",")}
              className="effort-range absolute inset-[3px] w-[calc(100%-6px)]"
            />
          </div>

          <button
            type="button"
            aria-label={`Reset to ${label(defaultValue)}`}
            onClick={() => {
              pick(defaultValue);
              setOpen(false);
            }}
            className="mt-1.5 text-[11px] text-ink-faint hover:text-ink-soft"
          >
            Reset to {label(defaultValue)}
          </button>
        </div>
      )}
    </div>
  );
}
