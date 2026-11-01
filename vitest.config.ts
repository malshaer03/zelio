import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    // These tests drive real git repos and child processes. Running all files
    // at once starves the event loop enough that run promises miss their wait
    // windows, so keep the integration suite deterministic.
    fileParallelism: false,
  },
});
