# Working on Zelio

## Tests

Run the smallest thing that proves the change.

```bash
pnpm exec vitest run test/<the-test>.test.ts   # while iterating
pnpm test:changed                              # tests affected by local changes
pnpm test:fast                                 # in-memory routes and UI: seconds
pnpm test:integration                          # git repos, processes, sockets
pnpm test                                      # both, once before handoff
```

`test:fast` is the loop: in-memory routes and pure UI, about ten seconds. The
integration files drive real git repositories, worktrees, child processes, and
10ms polling windows — two minutes, and the only tier that breaks without a type
error. They are listed in `vitest.config.ts`; a test that spawns a process or
opens a port belongs there.

Every wait is `vi.waitFor` with a wall-clock timeout and retries, so parallel
files that starve the event loop still settle. Keep it that way: fixed-iteration
polling loops shrink under load and flake, and no budget may be shorter than
15 seconds — `vi.waitFor` defaults to one, which a loaded machine cannot promise
a real run.

GitHub Actions runs `pnpm check` on every pull request. That run is the arbiter,
so budget roughly two minutes for `pnpm test` once before handoff, not after
every edit.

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
