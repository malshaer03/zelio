import { defineConfig, type Plugin } from "vitest/config";

// happy-dom files run in Vite's client environment, where Vitest externalizes
// `builtinModules`. Node 22's list leaves out prefix-only modules such as
// `node:sqlite`, so a happy-dom test that boots the server (auto-mode-app)
// cannot resolve `src/db/db.ts` there. Externalize them too.
const prefixOnlyBuiltins: Plugin = {
  name: "zelio:prefix-only-builtins",
  configResolved(config) {
    for (const environment of Object.values(config.environments)) {
      const external = environment.resolve.external;
      if (!Array.isArray(external)) continue;
      for (const id of ["node:sqlite", "node:test", "node:sea"]) {
        if (!external.includes(id)) external.push(id);
      }
    }
  },
};

export default defineConfig({
  plugins: [prefixOnlyBuiltins],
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
