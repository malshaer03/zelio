import { cn } from "../lib/utils";

/** Marks a New task button that will reopen a hidden dialog. */
export function DraftDot({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="Draft waiting"
      data-draft-dot=""
      className={cn("size-2.5 shrink-0 rounded-full bg-warning-ink", className)}
    />
  );
}
