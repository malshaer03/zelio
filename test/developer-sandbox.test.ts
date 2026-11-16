import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { developerSandbox } from "../src/run/developer-sandbox.js";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("developer sandbox", () => {
  it("does not enable itself for non-developer runs", () => {
    vi.stubEnv("ZELIO_DEVELOPER_SANDBOX", "1");
    expect(developerSandbox(process.cwd(), false)).toBeUndefined();
  });

  it("is disabled by default", () => {
    vi.stubEnv("ZELIO_DEVELOPER_SANDBOX", "");
    expect(developerSandbox(process.cwd(), true)).toBeUndefined();
  });

  it("rejects unsupported platforms or invalid read grants before launch", () => {
    vi.stubEnv("ZELIO_DEVELOPER_SANDBOX", "1");
    vi.stubEnv("ZELIO_SANDBOX_READ_PATHS", '["relative"]');
    expect(() => developerSandbox(process.cwd(), true)).toThrow();
  });

  it.skipIf(process.platform !== "darwin")(
    "enforces filesystem rules on the process and children",
    () => {
      vi.stubEnv("ZELIO_DEVELOPER_SANDBOX", "1");
      vi.stubEnv("ZELIO_SANDBOX_READ_PATHS", "[]");
      const root = mkdtempSync(join(tmpdir(), "zelio-sandbox-test-"));
      roots.push(root);
      const worktree = join(root, "work");
      // Use an existing directory for each allow/deny rule.
      mkdirSync(worktree);
      const secret = join(root, "secret");
      writeFileSync(secret, "private");
      const sandbox = developerSandbox(worktree, true)!;
      const script =
        'read line; echo "$line"; echo ok > "$1/inside"; cat "$2" >/dev/null 2>&1 && exit 2; /bin/sh -c \'echo escaped > "$1"\' sh "$2" 2>/dev/null && exit 3; echo changed > "$3" 2>/dev/null && exit 4; exit 0';
      const settings = sandbox.wrap("/bin/true", []).args[2]!;
      const launch = sandbox.wrap("/bin/sh", ["-c", script, "sh", worktree, secret, settings]);
      try {
        const result = spawnSync(launch.command, launch.args, {
          cwd: worktree,
          encoding: "utf8",
          input: "harness-stdio\n",
          timeout: 30_000,
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("harness-stdio");
        expect(readFileSync(settings, "utf8")).toContain("denyRead");
        expect(readFileSync(join(worktree, "inside"), "utf8")).toBe("ok\n");
        expect(readFileSync(secret, "utf8")).toBe("private");
      } finally {
        sandbox.cleanup();
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "refuses to launch when its policy file is missing",
    () => {
      vi.stubEnv("ZELIO_DEVELOPER_SANDBOX", "1");
      vi.stubEnv("ZELIO_SANDBOX_READ_PATHS", "[]");
      const root = mkdtempSync(join(tmpdir(), "zelio-sandbox-test-"));
      roots.push(root);
      const sandbox = developerSandbox(root, true)!;
      const marker = join(root, "launched");
      const launch = sandbox.wrap("/usr/bin/touch", [marker]);
      sandbox.cleanup();
      const result = spawnSync(launch.command, launch.args, { cwd: root, encoding: "utf8" });
      expect(result.status).not.toBe(0);
      expect(() => readFileSync(marker)).toThrow();
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "terminates the sandbox process group",
    async () => {
      vi.stubEnv("ZELIO_DEVELOPER_SANDBOX", "1");
      vi.stubEnv("ZELIO_SANDBOX_READ_PATHS", "[]");
      const root = mkdtempSync(join(tmpdir(), "zelio-sandbox-test-"));
      roots.push(root);
      const sandbox = developerSandbox(root, true)!;
      const launch = sandbox.wrap("/bin/sh", ["-c", "echo ready; exec /bin/sleep 60"]);
      const child = spawn(launch.command, launch.args, {
        cwd: root,
        detached: true,
        stdio: "pipe",
      });
      try {
        await new Promise<void>((resolve, reject) => {
          child.stdout.once("data", () => resolve());
          child.once("error", reject);
          child.once("exit", () => reject(new Error("sandbox exited before ready")));
        });
        const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
        sandbox.signal(child, "SIGKILL");
        await exited;
        expect(() => process.kill(-child.pid!, 0)).toThrow();
      } finally {
        sandbox.signal(child, "SIGKILL");
        sandbox.cleanup();
      }
    },
    30_000,
  );
});
