import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = fileURLToPath(new URL("./src/web", import.meta.url));
const outDir = fileURLToPath(new URL("./dist/web", import.meta.url));

/**
 * sw.js is hand-written, but its cache name must change with the shell. The
 * index names every hashed asset, so hashing the document is enough to
 * invalidate a deploy without a service-worker build pipeline.
 */
function serviceWorkerVersion() {
  return {
    name: "zelio-service-worker-version",
    apply: "build",
    closeBundle() {
      const html = readFileSync(join(outDir, "index.html"), "utf8");
      const version = createHash("sha256").update(html).digest("hex").slice(0, 12);
      const template = readFileSync(join(root, "public/sw.js"), "utf8");
      writeFileSync(join(outDir, "sw.js"), template.replaceAll("__BUILD__", version));
    },
  };
}

export default defineConfig({
  root,
  plugins: [react(), tailwindcss(), serviceWorkerVersion()],
  build: {
    outDir,
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:7400",
    },
  },
});
