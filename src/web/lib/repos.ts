import { createContext, useContext } from "react";

import type { Ticket } from "./api";

/**
 * The repos a board covers, as the cards see them. `addedNames` is empty on a
 * single-repo board, and then no chip and no filter render anywhere.
 */
export interface RepoScope {
  homeName: string;
  addedNames: string[];
}

export const EMPTY_REPO_SCOPE: RepoScope = { homeName: "", addedNames: [] };

export const RepoScopeContext = createContext<RepoScope>(EMPTY_REPO_SCOPE);

export function useRepoScope(): RepoScope {
  return useContext(RepoScopeContext);
}

/** The repo a ticket runs in: its named repo, or the home repo when it names none. */
export function ticketRepoName(ticket: Pick<Ticket, "repo">, homeName: string): string {
  return ticket.repo ? ticket.repo : homeName;
}

/** Tone classes from the existing design tokens, one per slot. */
const REPO_TONES = [
  "bg-brand-soft text-brand-soft-ink",
  "bg-success-soft text-success-ink",
  "bg-warning-soft text-warning-ink",
  "bg-danger-soft text-danger-ink",
  "bg-muted text-ink-soft",
] as const;

/** A repo keeps the same colour on every board load: the name picks the slot. */
export function repoTone(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return REPO_TONES[hash % REPO_TONES.length]!;
}

export const REPO_FILTER_KEY = "zelio.repoFilter";
export const ALL_REPOS = "all";

/** The saved repo filter, or "all". Storage can be blocked, so every read is guarded. */
export function readRepoFilter(): string {
  try {
    return window.localStorage.getItem(REPO_FILTER_KEY) || ALL_REPOS;
  } catch {
    return ALL_REPOS;
  }
}

export function saveRepoFilter(value: string): void {
  try {
    window.localStorage.setItem(REPO_FILTER_KEY, value);
  } catch {
    // The filter still works for this visit; it just is not remembered.
  }
}
