# Empty Threads Design

## Intent

Clicking New thread persists a panel conversation immediately. Abandoned
ones stack up in the sidebar as identical "New thread" rows.

## Rule

A panel thread is _pristine empty_ when it has no messages, no saved plan,
no summary, no stored title, is not pinned, is not archived, and no ticket
links to it. Nothing a person did deliberately is pristine.

- `listThreads()` excludes pristine threads, so the sidebar only shows
  threads that have started (or were pinned/renamed/archived on purpose).
  Existing piles disappear from view immediately.
- Starting a new thread (`newThread`) reuses the newest pristine thread —
  repointed at the requested environment/repo — and deletes every other
  pristine thread, so duplicates cannot accumulate and the pile is cleaned
  out of the database on the next New thread.
- `setThreadMeta` still returns the summary for a pristine thread (e.g. a
  repo-only patch before the first message), even though it does not list.

## Non-goals

Lazy creation (no row until first message) was rejected: it reworks the
send path, project picker, and panel/chat duality for the same visible
result. Wizard (`task`) sessions, handoff continuations, and forks keep
their existing creation paths untouched.
