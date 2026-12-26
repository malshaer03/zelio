# Empty Threads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Untouched empty panel threads neither list in the sidebar nor accumulate; starting a new thread reuses one and prunes the rest.

**Architecture:** All logic in `ZelioDb` (`src/db/db.ts`): a shared pristine-empty predicate in SQL, `listThreads()` excludes pristine rows, new `newThread(environment, repo)` reuses/prunes, `setThreadMeta` returns summaries via an unfiltered internal reader. The POST `/api/orchestrator/threads` route calls `newThread` instead of `newConversation`.

**Tech Stack:** TypeScript, `node:sqlite`, Vitest.

**Spec:** docs/superpowers/specs/2026-12-26-empty-threads-design.md

## Global Constraints

- Pristine = panel, 0 messages, plan NULL, summary NULL, no stored title, not pinned, not archived, no ticket linked.
- No UI changes; the client renders whatever `/api/orchestrator/threads` returns.
- Preserve the uncommitted attachment-upload changes in the working tree.
- Per AGENTS.md: format changed files with `oxfmt`, run `pnpm check`, run only the changed test files (no full suite locally).

## Review Focus

- A pristine thread that is the active selection gets its first message: it must become visible with that message's title.
- Pinning or renaming a pristine thread makes it list immediately.
- A repo/environment-only meta patch on a pristine thread returns its summary, not null.
- A thread with a saved plan but no messages is not pristine and is never pruned.
- Reuse must not resurrect a wizard session or a handoff continuation.

---

### Task 1: Pristine-empty listing, reuse, and pruning

**Files:**

- Modify: `src/db/db.ts` (listThreads, setThreadMeta, new method `newThread`)
- Modify: `src/server/app.ts` (POST /api/orchestrator/threads)
- Test: `test/chat-threads-db.test.ts`, `test/chat-threads-server.test.ts`

**Interfaces:**

- Produces: `newThread(environment?: ThreadEnvironment, repo?: string | null): Conversation` on ZelioDb — reuses newest pristine panel thread (repointed), deletes other pristine threads, else creates via `newConversation(undefined, "panel", environment, repo)`.

- [x] **Step 1: Write failing tests** — pristine threads do not list but appear after a message; pinned pristine lists; `newThread` reuses (same id, repointed repo/env) and prunes other pristine rows while keeping a planned/pinned one; server: created thread not listed until a message lands.
- [x] **Step 2: Run tests** — `pnpm test test/chat-threads-db.test.ts test/chat-threads-server.test.ts` — expect failures on the new assertions (and existing assertions that assumed empties list).
- [x] **Step 3: Implement** — SQL pristine predicate shared by the list query and the prune/reuse queries; internal unfiltered summary reader for `setThreadMeta`; route calls `newThread`.
- [x] **Step 4: Run tests + `pnpm check`** — expect pass; fix existing tests that relied on empty threads listing by giving those threads a message first.
- [x] **Step 5: Commit**
