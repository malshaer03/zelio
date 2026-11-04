/**
 * Three bars hanging in a tray — the board, not the chat. The same mark the
 * cloud app uses.
 *
 * The mark is monochrome: it draws from currentColor so on the board's light
 * surface it inherits ink and reads black and white. A dark surface can pass
 * `text-logo` to tint it lime; the geometry never changes between themes.
 */
export function Logo({ className, size = 24 }: { className?: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
    >
      <rect x="2" y="2" width="20" height="20" rx="5.5" stroke="currentColor" strokeWidth="1.7" />
      <rect x="6.2" y="6.2" width="3.2" height="9.6" rx="1" fill="currentColor" />
      <rect x="10.4" y="6.2" width="3.2" height="7.2" rx="1" fill="currentColor" />
      <rect x="14.6" y="6.2" width="3.2" height="9.6" rx="1" fill="currentColor" />
    </svg>
  );
}
