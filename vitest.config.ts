import { defineConfig } from "vitest/config";

/**
 * The files that drive a real process, git repository, or listening socket.
 * They are where the wall clock goes — `agent-run` and `merge-watch` alone are
 * two minutes of it — and they starve each other when they share a machine
 * with forty other files.
 *
 * They are not run one at a time: serialised they add up to the sum of their
 * durations, about nine minutes, which is worse than the flake. Instead they
 * get their own pass, so the fast files are not queued behind them and the
 * loop an agent runs while iterating stays in seconds.
 *
 * A new test that spawns a process or opens a port belongs in this list too.
 */
const INTEGRATION = [
  "test/agent-comments.test.ts",
  "test/agent-queue.test.ts",
  "test/agent-run.test.ts",
  "test/agent-status.test.ts",
  "test/cloud-board.test.ts",
  "test/cloud-config.test.ts",
  "test/cloud-login.test.ts",
  "test/cloud-pair.test.ts",
  "test/comments.test.ts",
  "test/merge-watch.test.ts",
  "test/nudge.test.ts",
  "test/repo-index.test.ts",
  "test/retro-wiring.test.ts",
  "test/run-resume.test.ts",
  "test/server.test.ts",
  "test/thinking.test.ts",
  "test/tunnel.test.ts",
  "test/voice.test.ts",
  "test/workflow.test.ts",
  "test/worktree.test.ts",
];

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 30_000,
    projects: [
      // `pnpm test:fast`: in-memory routes and pure UI. Seconds, not minutes.
      {
        extends: true,
        test: { name: "fast", include: ["test/**/*.test.ts"], exclude: INTEGRATION },
      },
      // `pnpm test:integration`: git repos, child processes, sockets.
      { extends: true, test: { name: "integration", include: INTEGRATION } },
    ],
    // Files run in parallel (Vitest's default). The integration tests drive
    // real git repos and child processes, so their waits use `vi.waitFor`:
    // a wall-clock timeout with retries keeps them stable when parallel files
    // starve the event loop. Don't reintroduce fixed-iteration polling loops.
  },
});
