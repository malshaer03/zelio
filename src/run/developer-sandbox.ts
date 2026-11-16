import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createRequire } from "node:module";
import type { ChildProcess } from "node:child_process";

/** A deliberately opt-in policy; the server's environment is trusted configuration. */
export function developerSandbox(
  cwd: string,
  enabled: boolean,
):
  | {
      wrap: (command: string, args: string[]) => { command: string; args: string[] };
      signal: (child: ChildProcess, signal: NodeJS.Signals) => void;
      cleanup: () => void;
    }
  | undefined {
  if (!enabled || process.env.ZELIO_DEVELOPER_SANDBOX !== "1") return undefined;
  if (process.platform !== "darwin") {
    throw new Error("ZELIO_DEVELOPER_SANDBOX currently requires macOS");
  }
  const worktree = realpathSync(cwd);
  let extraReads: unknown = [];
  try {
    extraReads = JSON.parse(process.env.ZELIO_SANDBOX_READ_PATHS ?? "[]");
  } catch {
    throw new Error("ZELIO_SANDBOX_READ_PATHS must be a JSON array of absolute paths");
  }
  if (
    !Array.isArray(extraReads) ||
    extraReads.some((p) => typeof p !== "string" || !isAbsolute(p))
  ) {
    throw new Error("ZELIO_SANDBOX_READ_PATHS must be a JSON array of absolute paths");
  }
  const reads = extraReads.map((path: string) => realpathSync(path));
  const require = createRequire(import.meta.url);
  const cli = join(
    require.resolve("@anthropic-ai/sandbox-runtime/package.json"),
    "..",
    "dist",
    "cli.js",
  );
  const dir = mkdtempSync(join(tmpdir(), "zelio-sandbox-"));
  const settings = join(dir, "settings.json");
  try {
    writeFileSync(
      settings,
      JSON.stringify({
        network: {
          allowedDomains: ["api.anthropic.com", "api.openai.com"],
          deniedDomains: [],
          allowLocalBinding: false,
        },
        filesystem: {
          denyRead: ["/Users", "/home", "/private/tmp", "/private/var", "/Volumes"],
          allowRead: [worktree, ...reads],
          allowWrite: [worktree],
          denyWrite: [join(worktree, ".git"), dir],
        },
      }),
      { mode: 0o600 },
    );
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    wrap: (command, args) => ({
      command: process.execPath,
      args: [cli, "--settings", settings, "--", command, ...args],
    }),
    signal: (child, signal) => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
