import { describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { ZelioDb } from "../src/db/db.js";
import {
  captureRunFacts,
  captureWorktree,
  commitAttempt,
  parseUnifiedDiff,
} from "../src/run/diff.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const sample = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
-old line
+new line
+extra line
 context
diff --git a/docs/old.md b/docs/old.md
deleted file mode 100644
--- a/docs/old.md
+++ /dev/null
@@ -1 +0,0 @@
-removed
`;

describe("the stored diff", () => {
  it("finds an existing PR when a retry made no new commits", async () => {
    const root = mkdtempSync(join(tmpdir(), "zelio-run-facts-"));
    const repo = join(root, "repo");
    const remote = join(root, "remote.git");
    const gh = join(root, "gh");
    try {
      execFileSync("git", ["init", "-q", "-b", "main", repo]);
      execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
      execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"]);
      writeFileSync(join(repo, "README.md"), "seed\n");
      execFileSync("git", ["-C", repo, "add", "."]);
      execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
      execFileSync("git", ["init", "-q", "--bare", remote]);
      execFileSync("git", ["-C", repo, "remote", "add", "origin", remote]);
      execFileSync("git", ["-C", repo, "checkout", "-qb", "feature/retry"]);
      execFileSync("git", ["-C", repo, "push", "-qu", "origin", "feature/retry"]);
      writeFileSync(gh, "#!/bin/sh\nprintf '%s\\n' 'https://github.com/example/repo/pull/9'\n");
      chmodSync(gh, 0o755);

      const facts = await captureRunFacts(
        repo,
        execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        gh,
      );

      expect(facts).toEqual({
        branch: "feature/retry",
        commits: [],
        prUrl: "https://github.com/example/repo/pull/9",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not commit an untracked .env", async () => {
    const root = mkdtempSync(join(tmpdir(), "zelio-commit-attempt-"));
    const repo = join(root, "repo");
    try {
      execFileSync("git", ["init", "-q", "-b", "main", repo]);
      execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
      execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"]);
      writeFileSync(join(repo, "README.md"), "seed\n");
      execFileSync("git", ["-C", repo, "add", "."]);
      execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
      writeFileSync(join(repo, ".env"), "TOKEN=secret\n");
      writeFileSync(join(repo, "feature.txt"), "work\n");

      expect(await commitAttempt(repo, "wip")).toBe(true);
      const committed = execFileSync(
        "git",
        ["-C", repo, "show", "--name-only", "--format=", "HEAD"],
        { encoding: "utf8" },
      );
      expect(committed.trim()).toBe("feature.txt");
      expect(execFileSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" })).toBe(
        "?? .env\n",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("splits files and counts the added and removed lines", () => {
    const parsed = parseUnifiedDiff(sample);

    expect(parsed.files.map((file) => file.path)).toEqual(["src/a.ts", "docs/old.md"]);
    expect(parsed.files[0]).toMatchObject({ additions: 2, deletions: 1 });
    expect(parsed.files[1]).toMatchObject({ additions: 0, deletions: 1 });
    expect(parsed.additions).toBe(2);
    expect(parsed.deletions).toBe(2);
    expect(parsed.files[1]?.patch).toContain("--- a/docs/old.md");
  });

  it("returns nothing for a run that never changed a file", () => {
    expect(parseUnifiedDiff(null)).toEqual({ files: [], additions: 0, deletions: 0 });
  });

  it("captures every run's work on the branch, not only the latest run's", async () => {
    const root = mkdtempSync(join(tmpdir(), "zelio-branch-diff-"));
    const repo = join(root, "repo");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    try {
      execFileSync("git", ["init", "-q", "-b", "main", repo]);
      git("config", "user.name", "Test");
      git("config", "user.email", "test@example.com");
      writeFileSync(join(repo, "README.md"), "seed\n");
      git("add", ".");
      git("commit", "-qm", "seed");
      git("checkout", "-qb", "chore/ticket");

      // Run one changes the card and commits; the board commits between runs.
      writeFileSync(join(repo, "card.tsx"), "first run\n");
      git("add", ".");
      git("commit", "-qm", "run one");
      const secondRunStart = git("rev-parse", "HEAD");

      // Run two only touches a test, so its own slice is one file.
      writeFileSync(join(repo, "card.test.ts"), "second run\n");
      git("add", ".");
      git("commit", "-qm", "run two");

      const captured = await captureWorktree(repo, secondRunStart);
      expect(parseUnifiedDiff(captured.diff).files.map((file) => file.path)).toEqual([
        "card.test.ts",
        "card.tsx",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("serves the latest run with a diff", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const port = 7491;
    const app = createApp({ db, token, port, mergePollMs: 0 });
    const ticket = db.createTicket({
      title: "Show the changes",
      goal: "Make the diff visible",
      out_of_scope: "Changing the diff",
      acceptance: "The changes card shows the files",
      likely_files: ["src/a.ts"],
    });
    const run = db.startAgentRun(ticket.id, 1);
    db.finishAgentRun(run.id, {
      state: "completed",
      exit_code: 0,
      git_status: "M src/a.ts",
      git_diff: sample,
      error: null,
    });

    const response = await app.request(`http://127.0.0.1:${port}/api/tickets/${ticket.id}/diff`, {
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        "x-zelio-token": token,
      },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      files: { path: string }[];
      additions: number;
      deletions: number;
    };
    expect(body.files.map((file) => file.path)).toEqual(["src/a.ts", "docs/old.md"]);
    expect(body.additions).toBe(2);
    expect(body.deletions).toBe(2);
    db.close();
  });
});
