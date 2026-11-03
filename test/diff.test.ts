import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { parseUnifiedDiff } from "../src/run/diff.js";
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
