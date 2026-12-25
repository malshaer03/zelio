# Chat mode — design

Date: 2026-12-25. Status: approved in conversation ("for now chat", "go for it").

## Intent and why

Zelio's board is its power — parallel agents, worktrees, review, merge — but it is
heavyweight for "I just want to talk to an agent about something." pi-gui
(`minghinmatthewlam/pi-gui`) makes the opposite default feel effortless: a thread is a
living agent session you dip in and out of while other threads work in the background.

Zelio gains a **Chat mode** beside the board: a full-page, threads-first surface for
talking to the planner. The board does not change its job; chat is the low-ceremony
front door, the board is the back office.

## Decision already made

**Chat first, nothing runs until promoted.** A chat thread plans and discusses with the
orchestrator. Work only becomes tickets when the person confirms a draft plan — exactly
the flow `PlanPanel` already implements (`DraftReview` → confirm → tickets). Chat mode
must not silently create tickets or start runs.

## Goals

- A Board ⇄ Chat toggle, persisted, reachable the way a person reaches it (named mount
  path: sidebar nav + top-bar segmented control + `#/chat` hash route).
- Multiple planner threads: list, create, switch, rename, pin, archive/restore.
- Switching threads never loses a composer draft (per-thread drafts) or a running state.
- Auto-titles from the first user message (pi-gui's thread-title behaviour, zero-cost
  version: no extra model call).
- Queue follow-ups while a planner turn runs (pi-gui: Enter queues; a later phase adds
  steer). Queued items are visible and removable.
- Promote-to-ticket from a thread reuses the existing draft-review/confirm flow unchanged.

## Non-goals (v1)

- Token streaming of planner turns and mid-turn steering. Turns remain one HTTP round
  trip with the existing `TurnLine`/`ActionList` status while running. Streaming +
  steer is phase 2, because it needs server-side turn plumbing, not just UI.
- Thread = ticket linking (status pills from tickets, comments landing in threads).
  Phase 3.
- Fork/tree navigation, pi-gui-style per-thread workbench layouts, scheduled tasks,
  Add-to-Chat annotations. Backlog, in that order of disappointment.

## Approaches considered

1. **Resurrect the docked panel as a page (chosen).** `PlanPanel` becomes the main
   surface of a new `chat` page, with a threads sidebar. Reuses conversations,
   messages, plan confirm, planner choice. Cheapest honest path; the panel code already
   knows how to be a chat.
2. **Thread = ticket (rejected for v1).** Board rendered as a thread list, ticket
   drawer full-width. No new backend, but chat inherits spec ceremony
   (title/goal/scope/criteria) — the exact weight pi-gui avoids and the reason to
   have a chat mode at all.
3. **New chat backend (rejected).** A second conversation store beside `conversations`.
   Duplication with no benefit: the existing table already holds many panel
   conversations; only list/switch/title metadata is missing.

## How it works

### Data

`conversations` gains three columns (via the existing `ensureColumn` migrations):

- `title TEXT` — null until the first user message, then that message's first line,
  trimmed to ~72 chars. Rename writes it directly.
- `pinned INTEGER NOT NULL DEFAULT 0`
- `archived_at TEXT` — null while listed; archive stamps it (never deletes).

`kind = 'panel'` threads are the chat threads. `kind = 'task'` wizard sessions are
never listed (existing rule, unchanged). `activeConversation()` keeps its meaning for
legacy callers; chat mode addresses threads explicitly by id.

### Server

- `GET /api/orchestrator/threads` → thread summaries for `kind='panel'`:
  id, title (fallback: first user message, then "New thread"), pinned, archived_at,
  created_at, updated_at, message count.
- `POST /api/orchestrator/threads` → mints a panel conversation (the explicit,
  listable version of today's `/reset`).
- `POST /api/orchestrator/threads/meta` `{ conversationId, title?, pinned?, archived? }`
  → rename / pin-unpin / archive-restore. Unknown id → 404.
- `GET /api/orchestrator?conversationId=<id>` → that thread (falls back to active when
  absent, 404 semantics matching `addressedConversation` when given-but-missing).
- Existing turn/plan/confirm routes already accept `conversationId`; unchanged.

Auto-title is written in `db.appendMessage` when a user message lands in a title-less
conversation, so every door (panel, chat, future surfaces) titles consistently.

### Web

- `Page` gains `"chat"`; `#/chat` routing works through the existing hash router.
- Sidebar `NAV` gains Chat (icon `MessagesSquare`). Top bar gains a segmented
  `Board | Chat` control on board-family pages, so the toggle is visible where the
  board is. Choice persists in `localStorage` only as the last-visited page — the URL
  hash is already the persistence; no new setting.
- New `ChatPage` component (`src/web/components/chat-page.tsx`):
  - Left rail (desktop): New thread button, search filter, pinned section, Today /
    Lower sections by `updated_at`, archived section (collapsed). Row: title, relative
    time, running dot when a turn is in flight for that thread, hover actions
    (pin, archive/restore, rename inline).
  - Main: the existing `PlanPanel`, full width, keyed by thread id so its internal
    draft state resets per thread. `PlanPanel` gains an optional `threadId` prop used
    only to namespace its persisted composer draft
    (`zelio.chatDraft.<threadId>` in localStorage, flushed on change and on unmount).
  - Mobile: rail becomes a drawer toggled from the header (same pattern as pi-gui's
    ≤760px sidebar drawer); composer always visible.
- App state: `activeThreadId` (localStorage `zelio.activeThread`), loaded via the new
  GET-by-id; the board's existing `messages`/`plan`/send wiring is reused by passing
  the thread id into `api.send`/`api.savePlan`/`planConfirmed`.
- Queue: while `busy`, submitting in the composer appends to a visible queue
  (text, remove button). When the turn settles, the next queued message sends
  automatically. Stop clears the queue. (Steer arrives with phase 2 streaming.)
- Mount path test: render `App` at `#/chat`, stub `/api/*`, assert the thread list and
  composer appear — per AGENTS.md reachability rules, plus a db test for
  list/title/pin/archive and a server test for the threads routes.

## Constraints

- No `window.__zelio*` probes. No new dependencies.
- `pnpm check`; run only the touched test files locally (AGENTS.md budgets).
- Board mode must remain byte-for-byte the default experience: `#/board`, columns,
  New Task wizard, ticket drawer untouched. `SHOW_ORCHESTRATOR` docked panel stays off.
- Remote/tokenless capability gates: chat page follows the same `canWrite` rules as the
  panel (read when offline, writes disabled) — the gate's source is `useBoardMode()`,
  filled by `App` from `/api/me` capabilities, same as the board.

## Left to the builder

- Exact relative-time formatting (reuse existing helpers if present).
- Whether Today grouping includes a "Pinned" section above time buckets (recommended:
  yes, pi-gui does pinned-first).
- Queue placement (above composer, pi-gui-style) vs inline in transcript: above
  composer, capped height, scrolls internally.
