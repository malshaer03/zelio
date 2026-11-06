/**
 * The one way the board reads a pull request URL out of text.
 *
 * Two writers say the same fact in different words: the manager writes
 * "Pull request opened: <url>" when it observes a PR on the ticket branch, and
 * an agent reports "PR: <url>" in a done comment. The readers — the drawer's PR
 * chip, the reviewer's prompt, the merge watcher — must accept both spellings,
 * so the pattern belongs here rather than in each of them.
 */

const MARKER = /(?:Pull request opened:|PR:)\s*(https?:\/\/\S+)/;

/**
 * A pull request link, not any URL a sentence happened to contain. GitHub and
 * GitHub Enterprise both end in `/pull/<number>`; a comment that says "PR: see
 * the thread" must not become a board fact.
 */
const PR_URL = /^https?:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/\d+(?:[/?#]\S*)?$/;

/** The URL a comment points at, or null when it names none. */
export function pullRequestUrlIn(text: string): string | null {
  const match = text.match(MARKER);
  const raw = match?.[1]?.replace(/[),.;!?]+$/, "");
  return raw && PR_URL.test(raw) ? raw : null;
}
