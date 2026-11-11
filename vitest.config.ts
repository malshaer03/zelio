import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.{ts,tsx}"],
    testTimeout: 30_000,
    // Files run in parallel (Vitest's default). The integration tests drive
    // real git repos and child processes, so their waits use `vi.waitFor`:
    // a wall-clock timeout with retries keeps them stable when parallel files
    // starve the event loop. Don't reintroduce fixed-iteration polling loops.
  },
});
