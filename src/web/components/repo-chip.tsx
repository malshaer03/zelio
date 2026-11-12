import { FolderGit2 } from "lucide-react";

import type { Ticket } from "../lib/api";
import { repoTone, ticketRepoName, useRepoScope } from "../lib/repos";
import { cn } from "../lib/utils";

/**
 * Which repo a card runs in. Renders nothing on a single-repo board, so that
 * board looks exactly as it did before added repos existed.
 */
export function TicketRepoChip({ ticket, className }: { ticket: Ticket; className?: string }) {
  const scope = useRepoScope();
  if (scope.addedNames.length === 0) return null;
  const name = ticketRepoName(ticket, scope.homeName);
  if (!name) return null;
  return (
    <span
      data-repo-chip={name}
      title={`Runs in ${name}`}
      className={cn(
        "inline-flex min-w-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
        repoTone(name),
        className,
      )}
    >
      <FolderGit2 className="size-3 shrink-0" strokeWidth={2} aria-hidden="true" />
      <span className="max-w-[120px] truncate">{name}</span>
    </span>
  );
}
