import { cn } from "../lib/utils";

/**
 * Three bars in a tray — the board, not the chat. The same mark the cloud app
 * uses, in the same lime, drawn from currentColor so a caller can override it.
 */
export function Logo({ className, size = 24 }: { className?: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className={cn("text-logo", className)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
    >
      <rect x="3" y="3" width="18" height="18" rx="5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="7" y="7" width="4" height="10" rx="1.2" fill="currentColor" />
      <rect x="13" y="7" width="4" height="6" rx="1.2" fill="currentColor" opacity="0.55" />
    </svg>
  );
}
