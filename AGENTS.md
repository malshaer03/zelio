# Working on Zelio

## How this file is read

Every agent run reads this file from its worktree. Zelio also injects it into the
run's system prompt (up to 6000 characters), ahead of the person's In Progress
workflow notes, so a rule here outranks a board setting and loses only to the
board rules about status, worktree and review. Keep it about this repo: commands,
budgets, conventions.

Planner cards are capped at four acceptance checks. Work that needs a fifth is
split into cards, not packed onto one.

## Interactive agent delegation

For implementation work in Codex, the coordinating agent plans and reviews;
delegate bounded development tasks to `gpt-6-luna` when available. Start the
developer with no conversation history and provide only the relevant context,
requirements, constraints, affected paths, and specific verification steps.
The developer reports changes, check results, and unresolved issues. The
coordinator reviews the result and handles integration and final reporting.
Avoid extra agents and unnecessary tools or instructions. Handle small direct
tasks without delegation. If the requested model is unavailable, say so and
use the available default. This rule does not require Zelio board agents to
spawn their own subagents.

## Install

```bash
pnpm install
```

`node-pty` compiles a native module on install, so a dependency that builds one
needs an `allowBuilds` entry in `pnpm-workspace.yaml` or the install is refused
with `ERR_PNPM_IGNORED_BUILDS`. `lefthook` is listed for the git hooks and
`node-pty` for the terminal panel; `ubuntu-latest` has the python3 and C++
toolchain that build needs, a bare Mac does too.

## Tests

`pnpm check` is the loop: format, lint, and types. It does not run tests.

```bash
pnpm exec oxfmt <files you changed> # first: check fails on formatting alone
pnpm check                          # format, lint, types
pnpm test test/<the-test>.test.ts   # one file, when you touched one
pnpm test                           # full suite, ~100s, CI's job
```

Tests run on CI, on every pull request, as `pnpm test`. Do not run the full
suite locally, and do not report "the suite was not run" as a gap: the CI run is
the answer to that question.

If the change edits a file under `test/`, run that file. A test you changed and
did not run is the failure CI finds first.

Two commands look right and are not:

- `pnpm test:changed` and `--changed` see uncommitted work only. Once a run has
  committed, they print "No affected test files found" and exit 0 — a green that
  proves nothing.
- `vitest related <src files> --run` picks files from the import graph, and it is
  usually the whole suite: `src/server/auth.ts` selects 362 tests and 97s. Use it
  only when you want to know what a source change reaches.

The full suite runs files in parallel (Vitest's default) and drives real git
repositories, worktrees, child processes, and 10ms polling windows. Waits use
`vi.waitFor` with a wall-clock timeout of 15 seconds or more and retries, so
parallel files that starve the event loop still settle. Keep it that way:
fixed-iteration polling loops shrink under load and flake, and `vi.waitFor`
defaults to one second, which a loaded machine cannot promise a real run.

### Time

The board is running other agents while you read this, so every wall-clock
number inflates. Four rules keep a run in minutes:

- **Allow five minutes per integration test file, then stop and say so.** Shared
  machines can make tests much slower than their usual idle times. Keep quick
  checks such as `pnpm check` on a two-minute budget. Past the applicable budget,
  kill the command and report what you were checking rather than waiting for it.
- **`test/agent-run.test.ts` takes about two minutes alone, so it is the one file to wait out, not restart.** Its local command budget is eight minutes; board Verify checks may have a separate, shorter timeout. Run it once. If the shell returns while it still runs, read that session's output rather than starting it again, and never run two copies at once. While iterating, run only your changed tests with `-t '<name>'`; leave the whole file for the final check.
- **Do not create disposable verification scripts.** Put durable verification
  in `test/`. If a check cannot be run cheaply, report that limitation honestly;
  do not treat ticket size, complexity, or remaining implementation as a reason
  to stop or request a split. The planner owns sizing; the developer completes
  the assigned ticket.
- **Rerun the file, not the suite.** A failure is answered by reading it and
  running that one file again. Rerunning the whole suite to "see" costs minutes and
  tells you nothing the first run did not.

## Reachability

A test that mounts a component proves the component works, not that anything
mounts it: a ⌘J terminal shipped with 400 lines of panel tests and never
rendered, because `App.tsx` gated it on a capability `useBoard` filled only on
the tokenless path.

- **Name the mount path.** A panel, dialog, page, or shortcut needs one test that
  reaches it the way a person does — render `App`, or its route — not a test that
  renders the component directly. Stub `/api/*`, not the component's props.
- **Every gate names its value's source.** For each `if` that decides what
  renders (`capabilities`, `remote`, `offline`, a query param), say where the
  value is set and which branch leaves it empty. A value filled only on the
  branch you do not run is a feature that never appears.
- **No `window.__zelio*` probes in a commit.** If you count keystrokes to find
  out why something does not appear, report that; do not ship the counter.

## UI verification

```bash
pnpm verify:ui
```

This builds the app, boots a demo board in a temporary repository, captures the
main routes plus the ticket drawer and new-task dialog at 1440×1000 into
`artifacts/ui/`, and kills both the demo server and Chromium in a `finally`
block. It needs a Chromium binary; set `CHROMIUM_BIN=/path/to/chromium` if the
automatic lookup misses. Pass `--theme dark` to set `zelio.theme` before
capturing (meaningful once the theme setting is present), and `--out <dir>` to
change the output folder.

Do not start your own demo server or headless browser unless you need a
different flow. If you do, clean up both — a demo board on port 7411 and a
Chromium debugging port left behind will confuse the next run.

This is a verifier for pixels, not a test harness. Do not grow it into one, and
do not reach for it when a test in `test/` would answer the question: a build, a
demo server, and a browser are minutes of wall clock before the first assertion.

## Commits

Conventional Commits, lowercase imperative subject, no tool/model footers.
Keep a visual redesign and its supporting data/behaviour work together; split
unrelated changes.
