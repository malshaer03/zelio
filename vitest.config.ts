import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    // These tests drive real git repos and child processes. Running all files
    // at once starves the event loop enough that run promises miss their wait
    // windows, so keep the integration suite deterministic.
    //
    // Measured on this repo: default file parallelism ~61s but 4 timing
    // failures; 2 workers pass in ~61s; 3 workers fail one test; serial passes
    // in ~75s. Fourteen seconds is not worth a flaky suite. Iterate with
    // `pnpm test:changed` or one test file; keep the full run for handoff.
    fileParallelism: false,
  },
});
