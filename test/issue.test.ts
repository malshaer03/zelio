import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import type { CommentActions } from "../src/db/db.js";
import { createIssue, prepareIssue, ZELIO_ISSUE_REPO } from "../src/run/issue.js";
import type { AgentRuntime } from "../src/run/types.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { capabilitiesFor, markTunnelRequest } from "../src/server/principal.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
// Built at runtime so no token-shaped literal sits in the source for a secret scan.
const TOKEN_LIKE = ["ghp", "abcdefghijklmnopqrstuv1234"].join("_");
const ISSUE_URL = "https://github.com/malshaer03/zelio/issues/7";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-issue-test-"));
  made.push(dir);
  return dir;
}

/**
 * A fake gh that records its arguments and the body file it was given, then
 * prints an issue URL. `stderr` and `status` let a test make it fail instead.
 */
function fakeGh(options: { stderr?: string; status?: number; sleep?: number } = {}): {
  ghCommand: string;
  argvLog: string;
  bodyLog: string;
} {
  const dir = tempDir();
  const ghCommand = join(dir, "fake-gh");
  const argvLog = join(dir, "argv.log");
  const bodyLog = join(dir, "body.log");
  const failure = options.stderr
    ? `printf '%s\\n' ${JSON.stringify(options.stderr)} >&2\nexit ${options.status ?? 1}\n`
    : "";
  writeFileSync(
    ghCommand,
    `#!/bin/sh
printf '%s\\n' "$@" > ${JSON.stringify(argvLog)}
while [ $# -gt 0 ]; do
  if [ "$1" = "--body-file" ]; then cat "$2" > ${JSON.stringify(bodyLog)}; fi
  shift
done
${options.sleep ? `sleep ${options.sleep}\n` : ""}${failure}echo ${ISSUE_URL}
`,
  );
  chmodSync(ghCommand, 0o755);
  return { ghCommand, argvLog, bodyLog };
}

function setup() {
  const db = new ZelioDb(":memory:");
  const ticket = db.createTicket({ title: "Guard blocks cat", likely_files: [] });
  const token = generateToken();
  return { db, ticket, token };
}

function seedComment(
  db: ZelioDb,
  ticketId: string,
  actions: CommentActions | undefined = {
    issue: { title: "Guard blocks cat", body: "One shell read was blocked by the guard." },
  },
) {
  return db.addComment({
    ticket_id: ticketId,
    type: "system",
    author: "manager",
    text: "Suggested an issue for the guard",
    actions,
  });
}

function makeApp(db: ZelioDb, token: string, ghCommand: string) {
  const runtime: AgentRuntime = {
    spawn() {
      return {
        aborted: false,
        abort() {},
        events: (async function* () {
          yield { type: "settled" as const };
        })(),
      };
    },
  };
  return createApp({
    db,
    token,
    port: PORT,
    repoRoot: tempDir(),
    ghCommand,
    mergePollMs: 0,
    runtime,
  });
}

function fileIssue(
  app: ReturnType<typeof makeApp>,
  ticketId: string,
  commentId: string,
  token: string,
  body: unknown,
) {
  return app.request(`http://${HOST}/api/tickets/${ticketId}/comments/${commentId}/issue`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "content-type": "application/json",
      "x-zelio-token": token,
    },
    body: JSON.stringify(body),
  });
}

const goodBody = { title: "Guard blocks cat", body: "One shell read was blocked by the guard." };

describe("prepareIssue", () => {
  it("folds the title onto one line and drops path-like words and credentials", () => {
    const issue = prepareIssue(
      "Guard\nblocks src/run/bash-guard.ts",
      `Blocked in src/run/bash-guard.ts with ${TOKEN_LIKE}`,
    );
    expect(issue?.title).toBe("Guard blocks");
    expect(issue?.body).not.toContain("src/run");
    expect(issue?.body).not.toContain(TOKEN_LIKE);
  });

  it("caps the title at 120 characters and the body at 4000", () => {
    const issue = prepareIssue("t".repeat(300), "b".repeat(9000));
    expect(issue?.title.length).toBe(120);
    expect(issue?.body.length).toBe(4000);
  });

  it("returns null when cleaning leaves nothing to file", () => {
    expect(prepareIssue("src/a.ts", "lib/b.ts")).toBeNull();
  });
});

describe("createIssue", () => {
  it("runs gh issue create on the Zelio repo and returns the URL it printed", async () => {
    const gh = fakeGh();
    const result = await createIssue({
      ghCommand: gh.ghCommand,
      title: "Guard blocks cat",
      body: "Body text",
    });

    expect(result).toEqual({ url: ISSUE_URL });
    const argv = readFileSync(gh.argvLog, "utf8").split("\n");
    expect(argv.slice(0, 2)).toEqual(["issue", "create"]);
    expect(argv[argv.indexOf("--repo") + 1]).toBe(ZELIO_ISSUE_REPO);
    expect(ZELIO_ISSUE_REPO).toBe("malshaer03/zelio");
    expect(argv[argv.indexOf("--title") + 1]).toBe("Guard blocks cat");
    expect(readFileSync(gh.bodyLog, "utf8")).toBe("Body text");
  });

  it("throws a redacted message when gh fails", async () => {
    const gh = fakeGh({ stderr: `bad credentials ${TOKEN_LIKE}` });
    const error = await createIssue({ ghCommand: gh.ghCommand, title: "t", body: "b" }).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).not.toContain(TOKEN_LIKE);
    expect(message).toContain("bad credentials");
  });

  it("keeps the tail of a long gh failure, so the message stays bounded", async () => {
    const gh = fakeGh({ stderr: "noise ".repeat(1000) + "the real reason" });
    const error = await createIssue({ ghCommand: gh.ghCommand, title: "t", body: "b" }).catch(
      (cause: unknown) => cause,
    );

    const message = (error as Error).message;
    expect(message.length).toBeLessThanOrEqual(1000);
    expect(message).toContain("the real reason");
  });

  it("says plainly when gh is not installed", async () => {
    const error = await createIssue({
      ghCommand: join(tempDir(), "no-such-gh"),
      title: "t",
      body: "b",
    }).catch((cause: unknown) => cause);
    expect((error as Error).message).toBe("the gh command was not found");
  });
});

describe("POST /api/tickets/:id/comments/:commentId/issue", () => {
  it("files the issue, stores its URL on the comment, and posts no extra comment", async () => {
    const { db, ticket, token } = setup();
    const comment = seedComment(db, ticket.id);
    const gh = fakeGh();
    const app = makeApp(db, token, gh.ghCommand);

    const response = await fileIssue(app, ticket.id, comment.id, token, goodBody);
    expect(response.status).toBe(200);
    const json = (await response.json()) as { url: string; comment: { actions: CommentActions } };
    expect(json.url).toBe(ISSUE_URL);
    expect(json.comment.actions.issue?.url).toBe(ISSUE_URL);

    const stored = db.listComments(ticket.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.actions?.issue?.url).toBe(ISSUE_URL);
    const argv = readFileSync(gh.argvLog, "utf8").split("\n");
    expect(argv[argv.indexOf("--repo") + 1]).toBe("malshaer03/zelio");
  });

  it("sends gh the cleaned text, with credentials and path-like words removed", async () => {
    const { db, ticket, token } = setup();
    const comment = seedComment(db, ticket.id);
    const gh = fakeGh();
    const app = makeApp(db, token, gh.ghCommand);

    const response = await fileIssue(app, ticket.id, comment.id, token, {
      title: "Guard blocks src/run/bash-guard.ts",
      body: `Blocked in src/run/bash-guard.ts, token ${TOKEN_LIKE} in the log.`,
    });
    expect(response.status).toBe(200);

    const argv = readFileSync(gh.argvLog, "utf8");
    const body = readFileSync(gh.bodyLog, "utf8");
    expect(argv).not.toContain("src/run");
    expect(argv).not.toContain(TOKEN_LIKE);
    expect(body).toContain("in the log.");
    expect(body).not.toContain("src/run");
    expect(body).not.toContain(TOKEN_LIKE);
  });

  it("returns 409 with the redacted gh reason and leaves the comment unfiled", async () => {
    const { db, ticket, token } = setup();
    const comment = seedComment(db, ticket.id);
    const gh = fakeGh({ stderr: `authentication failed for ${TOKEN_LIKE}` });
    const app = makeApp(db, token, gh.ghCommand);

    const response = await fileIssue(app, ticket.id, comment.id, token, goodBody);
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).toContain("authentication failed");
    expect(text).not.toContain(TOKEN_LIKE);
    expect(db.listComments(ticket.id)[0]?.actions?.issue?.url).toBeUndefined();
  });

  it("refuses a second create on a comment that is already filed", async () => {
    const { db, ticket, token } = setup();
    const comment = seedComment(db, ticket.id);
    const gh = fakeGh();
    const app = makeApp(db, token, gh.ghCommand);

    expect((await fileIssue(app, ticket.id, comment.id, token, goodBody)).status).toBe(200);
    const again = await fileIssue(app, ticket.id, comment.id, token, goodBody);
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe("this issue is already filed");
  });

  it("rejects a second submit while the first is still filing", async () => {
    const { db, ticket, token } = setup();
    const comment = seedComment(db, ticket.id);
    const gh = fakeGh({ sleep: 1 });
    const app = makeApp(db, token, gh.ghCommand);

    const [first, second] = await Promise.all([
      fileIssue(app, ticket.id, comment.id, token, goodBody),
      fileIssue(app, ticket.id, comment.id, token, goodBody),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(db.listComments(ticket.id)[0]?.actions?.issue?.url).toBe(ISSUE_URL);
  });

  it("returns 404 for an unknown ticket, an unknown comment, or a comment on another ticket", async () => {
    const { db, ticket, token } = setup();
    const other = db.createTicket({ title: "Another ticket", likely_files: [] });
    const comment = seedComment(db, other.id);
    const gh = fakeGh();
    const app = makeApp(db, token, gh.ghCommand);

    expect((await fileIssue(app, "no-such-ticket", comment.id, token, goodBody)).status).toBe(404);
    expect((await fileIssue(app, ticket.id, "no-such-comment", token, goodBody)).status).toBe(404);
    const wrongTicket = await fileIssue(app, ticket.id, comment.id, token, goodBody);
    expect(wrongTicket.status).toBe(404);
    expect(existsSync(gh.argvLog)).toBe(false);
  });

  it("returns 409 for a comment that has no issue draft", async () => {
    const { db, ticket, token } = setup();
    const comment = seedComment(db, ticket.id, {
      fixPrompt: "Add to AGENTS.md: run pnpm fmt once.",
    });
    const gh = fakeGh();
    const app = makeApp(db, token, gh.ghCommand);

    const response = await fileIssue(app, ticket.id, comment.id, token, goodBody);
    expect(response.status).toBe(409);
    expect(existsSync(gh.argvLog)).toBe(false);
  });

  it("returns 400 for a body that is not a title and a body of text", async () => {
    const { db, ticket, token } = setup();
    const comment = seedComment(db, ticket.id);
    const gh = fakeGh();
    const app = makeApp(db, token, gh.ghCommand);

    for (const body of [
      { title: "", body: "text" },
      { title: "   ", body: "text" },
      { title: 3, body: "text" },
      { title: "Title", body: "" },
      { title: "Title" },
      "not an object",
    ]) {
      const response = await fileIssue(app, ticket.id, comment.id, token, body);
      expect(response.status).toBe(400);
    }
    expect(existsSync(gh.argvLog)).toBe(false);
    expect(db.listComments(ticket.id)[0]?.actions?.issue?.url).toBeUndefined();
  });

  it("refuses a tunnel principal, which never gets the issue capability", async () => {
    const { db, ticket, token } = setup();
    const comment = seedComment(db, ticket.id);
    const gh = fakeGh();
    const app = makeApp(db, token, gh.ghCommand);

    const phone = markTunnelRequest(
      new Request(`http://${HOST}/api/tickets/${ticket.id}/comments/${comment.id}/issue`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(goodBody),
      }),
      { kind: "tunnel", boardId: "board-1" },
    );
    const response = await app.request(phone);
    expect(response.status).toBe(403);
    expect(existsSync(gh.argvLog)).toBe(false);
    expect(db.listComments(ticket.id)[0]?.actions?.issue?.url).toBeUndefined();
  });
});

describe("issue:create capability", () => {
  it("is granted to the local board and never to a tunnel principal", () => {
    expect(capabilitiesFor({ kind: "local" })).toContain("issue:create");
    expect(capabilitiesFor({ kind: "tunnel", boardId: "board-1" })).not.toContain("issue:create");
  });
});
