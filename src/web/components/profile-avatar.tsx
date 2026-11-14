import { useState } from "react";

import { cn } from "../lib/utils";

/**
 * The account picture, or the local "Z" when there is none or it will not load.
 * A broken image is never shown: the first load error swaps in the letter.
 */
export function ProfileAvatar({
  avatarUrl,
  className,
}: {
  avatarUrl?: string | null;
  /** Size, shape and letter size. The picture fills the same box. */
  className: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (avatarUrl && avatarUrl !== failedUrl) {
    return (
      <img
        src={avatarUrl}
        alt=""
        onError={() => setFailedUrl(avatarUrl)}
        className={cn("shrink-0 object-cover", className)}
      />
    );
  }
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center bg-brand-soft font-bold text-brand-soft-ink",
        className,
      )}
    >
      Z
    </span>
  );
}
