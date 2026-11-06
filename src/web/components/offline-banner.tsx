import { RefreshCw, WifiOff } from "lucide-react";

function clock(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/**
 * A dropped socket has to look dropped. This bar stays until a snapshot lands,
 * names the last moment the Mac was heard from, and says the data on screen is
 * older than that. It never queues a write or pretends to retry one.
 */
export function OfflineBanner({
  offline,
  liveDown = false,
  lastSeen,
  lastUpdated,
  versionMismatch,
}: {
  offline: boolean;
  /** The socket dropped but polling still works; say so instead of freezing. */
  liveDown?: boolean;
  lastSeen: string | null;
  lastUpdated: string | null;
  versionMismatch: boolean;
}) {
  if (!offline && !versionMismatch && !liveDown) return null;

  const seen = clock(lastSeen);
  const updated = clock(lastUpdated);

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning-line bg-warning-soft px-4 py-2 text-[12.5px] text-warning-ink"
    >
      {!offline && liveDown ? (
        <span className="flex items-center gap-1.5 font-medium">
          <RefreshCw className="size-4 shrink-0" />
          Live connection paused. Polling the board every 30s.
        </span>
      ) : null}

      {offline ? (
        <>
          <span className="flex items-center gap-1.5 font-medium">
            <WifiOff className="size-4 shrink-0" />
            {seen ? `Mac offline since ${seen}` : "Mac offline"}
          </span>
          <span>Showing last data. Board writes are disabled until it returns.</span>
          {updated ? <span className="text-warning-ink">Last updated {updated}</span> : null}
        </>
      ) : null}

      {versionMismatch ? (
        <span className="flex items-center gap-1.5 font-medium">
          <RefreshCw className="size-4 shrink-0" />
          This build does not match the Mac. Update your Mac.
        </span>
      ) : null}
    </div>
  );
}
