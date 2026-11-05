# Working on Zelio

## Tests

Run the smallest thing that proves the change.

```bash
pnpm exec vitest run test/<the-test>.test.ts   # while iterating
pnpm test:changed                              # tests affected by local changes
pnpm test                                      # full suite, once before handoff
```

The full suite runs files in parallel (Vitest's default). It drives real git
repositories, worktrees, child processes, and 10ms polling windows. Waits use
`vi.waitFor` with wall-clock timeouts and retries, so parallel files that starve
the event loop still settle. Keep it that way: fixed-iteration polling loops
shrink under load and flake.

Budget roughly 70–80 seconds for `pnpm test` once, not after every edit. If you
are changing one area, run its test file directly: the UI-only files finish in
milliseconds, while `agent-run`, `worktree`, and `merge-watch` are the slow
integration files.

## UI verification

```bash
pnpm verify:ui
```

This builds the app, boots a demo board in a temporary repository, captures the
main routes plus the ticket drawer and new-task dialog at 1440×1000 into
`artifacts/ui/`, and kills both the demo server and Chromium in a `finally`
block. It needs a Chromium binary; set `CHROMIUM_BIN=/path/to/chromium` if the
automatic lookup misses. Pass `--theme dark` to set `zelio.theme` before
capturing (meaningful once the theme setting is present), `--out <dir>` to
change the output folder, and `--viewport 390x844 --mobile` to capture the
phone layout with touch emulation:

```bash
CHROMIUM_BIN=/path/to/chromium pnpm verify:ui --mobile --viewport 390x844
```

The mobile run also opens Search and the ticket rail, because those are the
screens most likely to overflow.

Do not start your own demo server or headless browser unless you need a
different flow. If you do, clean up both — a demo board on port 7411 and a
Chromium debugging port left behind will confuse the next run.

## Commits

Conventional Commits, lowercase imperative subject, no tool/model footers.
Keep a visual redesign and its supporting data/behaviour work together; split
unrelated changes.
