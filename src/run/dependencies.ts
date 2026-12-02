/**
 * A ticket that builds on other tickets waits in Todo until their pull requests
 * are merged. Shared by the board and the web app, so both agree on what a card
 * is still waiting for.
 */
import type { State } from "../db/lifecycle.js";

export interface DependencyFacts {
  state: State;
  /** Written by the merge watcher only. Done without it is not a merge. */
  merged_at?: string | null;
  archived_at?: string | null;
}

/** A draft's cards with each one after the cards it waits for; otherwise as given. */
export function inDependencyOrder<Card extends { id: string; depends_on?: string[] }>(
  cards: Card[],
): Card[] {
  const ordered: Card[] = [];
  const seen = new Set<Card>();
  const visit = (card: Card) => {
    if (seen.has(card)) return;
    seen.add(card);
    for (const id of card.depends_on ?? []) {
      const dependency = cards.find((item) => item.id === id);
      if (dependency) visit(dependency);
    }
    ordered.push(card);
  };
  cards.forEach(visit);
  return ordered;
}

/**
 * A draft card's `depends_on` rewritten from card ids to the tickets created for
 * them. A card removed from the draft has no ticket, so it is not waited for.
 */
export function withTicketIds<Card extends { depends_on?: string[] }>(
  card: Card,
  ids: ReadonlyMap<string, string>,
): Card {
  const waits = (card.depends_on ?? []).flatMap((id) => ids.get(id) ?? []);
  return { ...card, depends_on: waits.length > 0 ? waits : undefined };
}

/** The dependencies with no recorded merge, in the order the card lists them. */
export function unmergedDependencies(
  ticket: { depends_on?: string[] },
  find: (id: string) => DependencyFacts | null | undefined,
): string[] {
  return (ticket.depends_on ?? []).filter((id) => !find(id)?.merged_at);
}

/** Why an unmerged dependency can no longer merge, or null while it still can. */
export function stuckReason(dependency: DependencyFacts): string | null {
  if (dependency.merged_at) return null;
  if (dependency.archived_at) return "it was archived without a merged pull request";
  if (dependency.state === "cancelled") return "it was cancelled";
  if (dependency.state === "done") return "it was moved to Complete without a merged pull request";
  return null;
}
