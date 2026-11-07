# Working on Zelio

## Tests

`pnpm check` is the loop: format, lint, and types. It does not run tests.

```bash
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

## Commits

Conventional Commits, lowercase imperative subject, no tool/model footers.
Keep a visual redesign and its supporting data/behaviour work together; split
unrelated changes.
