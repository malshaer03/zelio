import { describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import {
  commitTicketWork,
  failureReport,
  hasTicketChanges,
  isSecretPath,
  publishBranch,
  redactCredentials,
  runChecks,
  ticketDiff,
  ticketDiffWithBase,
  worktreeFingerprint,
} from "../src/run/finish.js";

async function inTempRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "zelio-finish-"));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

function makeRepo(root: string, name = "repo"): string {
  const repo = join(root, name);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.com");
  writeFileSync(join(repo, "README.md"), "seed\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "seed");
  return repo;
}

describe("runChecks", () => {
  it("runs every check when they all pass", async () => {
    await inTempRoot(async (root) => {
      const results = await runChecks(root, [
        { label: "one", command: "echo one" },
        { label: "two", command: "true" },
      ]);

      expect(results.map((r) => [r.label, r.passed, r.exitCode, r.timedOut])).toEqual([
        ["one", true, 0, false],
        ["two", true, 0, false],
      ]);
      expect(results[0]?.output).toContain("one");
    });
  });

  it("stops at the first failure and does not run the rest", async () => {
    await inTempRoot(async (root) => {
      const results = await runChecks(root, [
        { label: "a", command: "true" },
        { label: "b", command: "exit 1" },
        { label: "c", command: "echo ran > marker.txt" },
      ]);

      expect(results.map((r) => [r.label, r.passed, r.exitCode])).toEqual([
        ["a", true, 0],
        ["b", false, 1],
      ]);
      expect(existsSync(join(root, "marker.txt"))).toBe(false);
    });
  });

  it("kills a check that outlives its timeout", async () => {
    await inTempRoot(async (root) => {
      const started = Date.now();
      const [result] = await runChecks(root, [{ label: "slow", command: "sleep 5" }], {
        timeoutMs: 300,
      });

      expect(result).toMatchObject({ passed: false, timedOut: true });
      expect(Date.now() - started).toBeLessThan(3_000);
    });
  });

  it("returns a timed out check without retrying it or running later checks", async () => {
    await inTempRoot(async (root) => {
      const marker = join(root, "attempts.txt");
      const [result] = await runChecks(
        root,
        [
          { label: "slow", command: "echo original; echo run >> attempts.txt; sleep 5" },
          { label: "later", command: "echo ran > later.txt" },
        ],
        { timeoutMs: 250, rerunFailed: true },
      );

      expect(result).toMatchObject({ passed: false, timedOut: true, output: "original\n" });
      expect(result?.durationMs).toBeGreaterThan(0);
      expect(readFileSync(marker, "utf8").trim().split("\n")).toEqual(["run"]);
      expect(existsSync(join(root, "later.txt"))).toBe(false);
    });
  });

  it("marks an actual failed command flaky when its retry passes", async () => {
    await inTempRoot(async (root) => {
      const marker = join(root, "attempts.txt");
      const [result] = await runChecks(
        root,
        [
          {
            label: "flaky",
            command:
              "echo run >> attempts.txt; test -f marker || { touch marker; exit 1; }; echo retry-passed",
          },
        ],
        { rerunFailed: true },
      );

      expect(result).toMatchObject({ passed: true, flaky: true, output: "retry-passed\n" });
      expect(readFileSync(marker, "utf8").trim().split("\n")).toEqual(["run", "run"]);
    });
  });

  it("stops a running check when the signal aborts", async () => {
    await inTempRoot(async (root) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 200);
      const marker = join(root, "attempts.txt");
      const [result] = await runChecks(
        root,
        [{ label: "held", command: "echo run >> attempts.txt; sleep 5" }],
        {
          signal: controller.signal,
          rerunFailed: true,
        },
      );

      expect(result).toMatchObject({ passed: false, timedOut: false });
      expect(result?.output).toContain("aborted");
      expect(readFileSync(marker, "utf8").trim().split("\n")).toEqual(["run"]);
    });
  });

  it("keeps only the last maxOutput characters", async () => {
    await inTempRoot(async (root) => {
      const [result] = await runChecks(
        root,
        [{ label: "noisy", command: "head -c 5000 /dev/zero | tr '\\0' x" }],
        { maxOutput: 100 },
      );

      expect(result?.output).toBe("x".repeat(100));
    });
  });

  it("reports a command whose directory is missing as failed, without throwing", async () => {
    await inTempRoot(async (root) => {
      const [result] = await runChecks(
        join(root, "missing"),
        [{ label: "nowhere", command: "true" }],
        { rerunFailed: true },
      );

      expect(result).toMatchObject({ passed: false, timedOut: false });
      expect(result?.output.length).toBeGreaterThan(0);
    });
  });
});

describe("failureReport", () => {
  it("names each failed check with its command and output", async () => {
    await inTempRoot(async (root) => {
      const results = await runChecks(root, [
        { label: "lint", command: "echo bad-thing; echo oops >&2; exit 3" },
      ]);
      const report = failureReport(results);

      expect(report).toContain(
        'Check "lint" failed (exit code 3): echo bad-thing; echo oops >&2; exit 3',
      );
      expect(report).toContain("bad-thing");
      expect(report).toContain("oops");
      expect(report).toContain("```text");
    });
  });

  it("names a timeout by its duration", async () => {
    await inTempRoot(async (root) => {
      const results = await runChecks(root, [{ label: "slow", command: "sleep 5" }], {
        timeoutMs: 200,
      });

      const report = failureReport(results);
      expect(report).toContain('Check "slow" timed out after');
      expect(report).not.toContain("failed");
    });
  });

  it("is empty when every check passed", async () => {
    await inTempRoot(async (root) => {
      expect(failureReport(await runChecks(root, [{ label: "ok", command: "true" }]))).toBe("");
    });
  });
});

describe("isSecretPath", () => {
  it.each([
    [".env", true],
    ["config/.env.local", true],
    ["a/server.pem", true],
    [".zelio/x", true],
    ["id_rsa", true],
    [".env.example", false],
    ["src/env.ts", false],
    ["README.md", false],
  ])("%s is secret: %s", (path, secret) => {
    expect(isSecretPath(path)).toBe(secret);
  });
});

describe("commitTicketWork", () => {
  it("commits a normal file", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      writeFileSync(join(repo, "feature.txt"), "work\n");

      const result = await commitTicketWork(repo, "ticket work");

      expect(result).toEqual({
        committed: true,
        head: git(repo, "rev-parse", "HEAD"),
        refused: [],
        error: null,
      });
      expect(git(repo, "log", "-1", "--format=%s")).toBe("ticket work");
    });
  });

  it("refuses a .env file and leaves it untracked", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      writeFileSync(join(repo, ".env"), "TOKEN=secret\n");
      writeFileSync(join(repo, "notes.txt"), "work\n");

      const result = await commitTicketWork(repo, "ticket work");

      expect(result).toMatchObject({ committed: true, refused: [".env"], error: null });
      expect(git(repo, "show", "--name-only", "--format=", "HEAD")).toBe("notes.txt");
      expect(git(repo, "status", "--porcelain")).toBe("?? .env");
    });
  });

  it("reports nothing committed when the tree is clean", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      const seed = git(repo, "rev-parse", "HEAD");

      expect(await commitTicketWork(repo, "nothing")).toEqual({
        committed: false,
        head: seed,
        refused: [],
        error: null,
      });
    });
  });
});

describe("publishBranch", () => {
  function setupRemote(root: string) {
    const remote = join(root, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    const repo = makeRepo(root);
    git(repo, "remote", "add", "origin", remote);
    git(repo, "checkout", "-qb", "feature/publish");
    writeFileSync(join(repo, "work.txt"), "work\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "work");
    return repo;
  }

  it("pushes, and reports the missing PR when gh is not installed", async () => {
    await inTempRoot(async (root) => {
      const repo = setupRemote(root);

      const result = await publishBranch(
        repo,
        "feature/publish",
        { title: "Work", body: "Body" },
        { gh: join(root, "no-such-gh") },
      );

      expect(result.pushed).toBe(true);
      expect(result.prUrl).toBeNull();
      expect(result.error?.startsWith("pull request:")).toBe(true);
      expect(git(repo, "rev-parse", "--abbrev-ref", "feature/publish@{upstream}")).toBe(
        "origin/feature/publish",
      );
    });
  });

  it("returns the PR URL that gh creates", async () => {
    await inTempRoot(async (root) => {
      const repo = setupRemote(root);
      const gh = join(root, "gh");
      writeFileSync(
        gh,
        [
          "#!/bin/sh",
          'if [ "$1" = pr ] && [ "$2" = view ]; then exit 1; fi',
          "printf '%s\\n' 'https://github.com/o/r/pull/7'",
          "",
        ].join("\n"),
      );
      chmodSync(gh, 0o755);

      const result = await publishBranch(
        repo,
        "feature/publish",
        { title: "Work", body: "Body" },
        { gh },
      );

      expect(result).toEqual({
        pushed: true,
        prUrl: "https://github.com/o/r/pull/7",
        error: null,
      });
    });
  });

  it("reports a failed push and publishes nothing", async () => {
    await inTempRoot(async (root) => {
      const repo = setupRemote(root);

      const result = await publishBranch(
        repo,
        "feature/publish",
        { title: "Work", body: "Body" },
        { remote: "nowhere" },
      );

      expect(result.pushed).toBe(false);
      expect(result.prUrl).toBeNull();
      expect(result.error).toBeTruthy();
    });
  });
});

describe("redactCredentials", () => {
  it("hides URL userinfo and token-shaped secrets", () => {
    expect(
      redactCredentials(
        "remote https://user:tok@github.com/o/r.git and ghp_abcdefghijklmnopqrstuv1234 and github_pat_11ABCDEFGHIJKLMNOPQRS_xyz",
      ),
    ).toBe("remote https://***@github.com/o/r.git and *** and ***");
  });
});

describe("hasTicketChanges", () => {
  it("is false for a clean checkout at its base", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      expect(await hasTicketChanges(repo, "main")).toBe(false);
    });
  });

  it("is false when the only change is a secret the board would refuse to commit", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      writeFileSync(join(repo, ".env"), "TOKEN=secret\n");
      expect(await hasTicketChanges(repo, "main")).toBe(false);
    });
  });

  it("is true for an untracked file in the worktree", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      writeFileSync(join(repo, "new.txt"), "new\n");
      expect(await hasTicketChanges(repo, "main")).toBe(true);
    });
  });

  it("is true for commits past the base even when the tree is clean", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      git(repo, "checkout", "-qb", "feature/work");
      writeFileSync(join(repo, "work.txt"), "work\n");
      git(repo, "add", ".");
      git(repo, "commit", "-qm", "work");
      expect(await hasTicketChanges(repo, "main")).toBe(true);
    });
  });

  it("uses local main when no base is given and origin has no default", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      expect(await hasTicketChanges(repo)).toBe(false);
      writeFileSync(join(repo, "more.txt"), "more\n");
      expect(await hasTicketChanges(repo)).toBe(true);
    });
  });

  it("does not block when the base cannot be resolved", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      expect(await hasTicketChanges(repo, "no-such-base")).toBe(true);
    });
  });

  it("is false, not thrown, for a directory that is not a repository", async () => {
    await inTempRoot(async (root) => {
      expect(await hasTicketChanges(join(root, "missing"))).toBe(false);
    });
  });
});

describe("worktreeFingerprint", () => {
  it("is equal while the work is unchanged, and changes when an untracked file is rewritten", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      writeFileSync(join(repo, "state.txt"), "draft\n");

      const first = await worktreeFingerprint(repo);
      expect(first).not.toBeNull();
      expect(await worktreeFingerprint(repo)).toBe(first);

      // A diff listing names the file either way; only its bytes differ.
      writeFileSync(join(repo, "state.txt"), "draft two\n");
      expect(await worktreeFingerprint(repo)).not.toBe(first);
    });
  });
});

describe("ticketDiff", () => {
  it("shows tracked changes and names untracked files, but never a secret", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      writeFileSync(join(repo, "README.md"), "changed\n");
      writeFileSync(join(repo, "new.txt"), "new\n");
      writeFileSync(join(repo, ".env"), "TOKEN=secret\n");

      const diff = await ticketDiff(repo);
      expect(diff).toContain("+changed");
      expect(diff).toContain("Untracked: new.txt");
      expect(diff).not.toContain("TOKEN=secret");
      expect(diff).not.toContain(".env");
    });
  });

  it("leaves out commits the base gained after the ticket branched", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      git(repo, "checkout", "-qb", "ticket");
      writeFileSync(join(repo, "ticket.txt"), "ticket work\n");
      git(repo, "add", ".");
      git(repo, "commit", "-qm", "ticket");
      git(repo, "checkout", "-q", "main");
      writeFileSync(join(repo, "landed.txt"), "landed on main later\n");
      git(repo, "add", ".");
      git(repo, "commit", "-qm", "later on main");
      git(repo, "checkout", "-q", "ticket");

      const diff = await ticketDiff(repo);
      expect(diff).toContain("+ticket work");
      expect(diff).not.toContain("landed.txt");
      expect(diff).not.toContain("landed on main later");
    });
  });

  it("compares against local main when the remote has not received its commit", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      const origin = join(root, "origin.git");
      execFileSync("git", ["init", "-q", "--bare", origin]);
      git(repo, "remote", "add", "origin", origin);
      git(repo, "push", "-q", "-u", "origin", "main");

      // A commit lands on local main and never reaches origin. The ticket is cut
      // from it, so the remote's fork point is older than the real one; using it
      // would put another change in this ticket's diff.
      writeFileSync(join(repo, "inherited.txt"), "already on main\n");
      git(repo, "add", ".");
      git(repo, "commit", "-qm", "inherited on main");
      git(repo, "checkout", "-qb", "ticket");
      writeFileSync(join(repo, "ticket.txt"), "ticket work\n");
      git(repo, "add", ".");
      git(repo, "commit", "-qm", "ticket");

      const { diff, base } = await ticketDiffWithBase(repo);
      expect(base).toBe(git(repo, "rev-parse", "main"));
      expect(diff).toContain("+ticket work");
      expect(diff).not.toContain("inherited.txt");
      expect(diff).not.toContain("already on main");
    });
  });

  it("keeps the diff within maxChars and says it was cut", async () => {
    await inTempRoot(async (root) => {
      const repo = makeRepo(root);
      writeFileSync(join(repo, "README.md"), `${"x".repeat(3_000)}\n`);

      const diff = await ticketDiff(repo, 500);
      expect(diff.length).toBeLessThanOrEqual(500);
      expect(diff.endsWith("… (diff truncated)")).toBe(true);
    });
  });

  it("is empty, not thrown, for a directory that is not a repository", async () => {
    await inTempRoot(async (root) => {
      expect(await ticketDiff(join(root, "missing"))).toBe("");
    });
  });
});
