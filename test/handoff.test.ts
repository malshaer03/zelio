import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { buildPrompt, fallbackHandoff } from "../src/orchestrator/runtime.js";
import type { DraftCard, Plan } from "../src/orchestrator/types.js";
import { createApp, type SummaryRequest } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { Turn } from "../src/web/components/plan-panel.js";

const PORT = 7420;
const HOST = `127.0.0.1:${PORT}`;

const card: DraftCard = {
  id: "c1",
  title: "Export the board as CSV",
  goal: "A person can download the board as a spreadsheet.",
  out_of_scope: "Importing a CSV.",
  acceptance: "Export downloads a file with one row per ticket.",
  likely_files: ["src/server/app.ts"],
  rationale: "You asked to get the data out.",
  assumed: [],
  decided: [],
};

const plan: Plan = { reply: "One card.", questions: [], cards: [card] };

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-handoff-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function post(app: ReturnType<typeof createApp>, path: string, token: string, body: unknown) {
  return app.request(`http://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function fillConversation(db: ZelioDb, turns = 10): string {
  for (let i = 0; i < turns; i++) {
    db.appendMessage("user", `request ${i}`);
    db.appendMessage("assistant", `answer ${i}`);
  }
  return db.activeConversation().id;
}

describe("the handoff prompt", () => {
  it("puts the summary text inline and names the old conversation as a reference", () => {
    const prompt = buildPrompt([{ role: "user", content: "now do the next thing" }], "", null, [], {
      conversationId: "old-conversation-id",
      summary: "Goal: export the board. Constraint: no new dependency.",
      messageCount: 20,
    });

    expect(prompt).toContain("Goal: export the board. Constraint: no new dependency.");
    expect(prompt).toContain("old-conversation-id");
    expect(prompt).toContain("full transcript still exists");
    // The id is not a substitute for the content: the summary must be inline.
    expect(prompt.indexOf("Goal: export the board")).toBeLessThan(
      prompt.indexOf("now do the next thing"),
    );
  });

  it("falls back to the first message, last turns, draft, board and old id", () => {
    const messages = Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: index % 2 === 0 ? `turn ${index / 2}` : `reply ${(index - 1) / 2}`,
      kind: "message" as const,
    }));

    const summary = fallbackHandoff({
      messages,
      plan,
      board: [{ id: "T-123", title: "Accepted work", state: "todo" }],
      conversationId: "old-id",
    });

    expect(summary).toContain("First message:\nPerson: turn 0");
    expect(summary).toContain("Last 4 turns:");
    expect(summary).toContain("turn 5");
    expect(summary).toContain("reply 5");
    expect(summary).toContain("Export the board as CSV");
    expect(summary).toContain("T-123 [todo] Accepted work");
    expect(summary).toContain("Full transcript conversation id: old-id");
  });
});

describe("a database from before the handoff columns", () => {
  it("opens, adds the columns once, and reads old messages as ordinary messages", () => {
    const file = join(tempDir(), "zelio.db");
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY, plan TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE orchestrator_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    const now = new Date().toISOString();
    old
      .prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)")
      .run("legacy", now, now);
    old
      .prepare(
        "INSERT INTO orchestrator_messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("m1", "legacy", "user", "old words", now);
    old.close();

    const first = new ZelioDb(file);
    expect(first.getConversation("legacy")?.messages[0]?.kind).toBe("message");
    first.appendMessage("assistant", "Continuing in a new chat.", "note");
    first.close();

    // Re-opening must not try the ALTER TABLE again.
    const second = new ZelioDb(file);
    expect(second.activeConversation().messages.map((message) => message.kind)).toEqual([
      "message",
      "note",
    ]);
    second.close();
  });
});

describe("message 21", () => {
  it("summarises, rotates, and runs the turn in a new conversation", async () => {
    const db = new ZelioDb(":memory:");
    const oldId = fillConversation(db);
    db.setPlan(plan);
    const token = generateToken();
    const summaries: SummaryRequest[] = [];
    let handoffSeen: unknown;

    const app = createApp({
      db,
      token,
      port: PORT,
      summarize: async (request) => {
        summaries.push(request);
        return "Goal: export the board. Constraint: no new dependency. Rejected: a web UI.";
      },
      plan: async (_messages, _brief, draft, _board, _status, handoff) => {
        handoffSeen = handoff;
        // The draft that was on the table before the switch comes through.
        expect(draft?.cards[0]?.id).toBe("c1");
        return plan;
      },
    });

    const response = await post(app, "/api/orchestrator/messages", token, {
      text: "message 21",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      conversation: {
        id: string;
        messages: { role: string; content: string; kind: string }[];
        plan: Plan;
        summary: string;
      };
    };

    expect(body.conversation.id).not.toBe(oldId);
    expect(body.conversation.messages.map((message) => message.kind)).toEqual([
      "note",
      "message",
      "message",
    ]);
    expect(body.conversation.messages[0]!.content).toContain("20 messages carried over");
    expect(body.conversation.messages[1]).toMatchObject({ role: "user", content: "message 21" });
    expect(body.conversation.plan.cards[0]!.id).toBe("c1");
    expect(body.conversation.summary).toContain("Goal: export the board");

    // The old row keeps its own summary, and the summary pass saw the old chat.
    expect(db.getConversation(oldId)?.summary).toContain("Goal: export the board");
    expect(summaries[0]?.conversationId).toBe(oldId);
    expect(summaries[0]?.messages).toHaveLength(20);
    expect(handoffSeen).toMatchObject({
      conversationId: oldId,
      summary: "Goal: export the board. Constraint: no new dependency. Rejected: a web UI.",
      messageCount: 20,
    });

    // The new chat starts empty apart from its own note, message, and reply.
    expect(db.stats().messages).toBe(23);
  });

  it("still runs when the summary harness exits non-zero, using the fallback", async () => {
    const dir = tempDir();
    const marker = join(dir, "summary-failed.marker");
    const harness = join(dir, "stub-harness.mjs");
    const text =
      "```json\n" + JSON.stringify({ reply: "continued", questions: [], cards: [] }) + "\n```";
    writeFileSync(
      harness,
      `#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
const marker = ${JSON.stringify(marker)};
// \`pi list --no-approve\` runs before each session to find personal packages;
// it lists none here, so the one failure below lands on the summary call.
if (process.argv[2] === "list") process.exit(0);
if (!existsSync(marker)) {
  writeFileSync(marker, "1");
  process.exit(1);
}
process.stdin.once("data", () => {
  process.stdout.write(JSON.stringify({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: ${JSON.stringify(text)} }
  }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "agent_settled" }) + "\\n");
});
process.stdin.on("end", () => process.exit(0));
`,
    );
    chmodSync(harness, 0o755);

    const db = new ZelioDb(":memory:");
    const oldId = fillConversation(db);
    const token = generateToken();
    const app = createApp({
      db,
      token,
      port: PORT,
      harness,
      index: async () => {
        throw new Error("no repo in this test");
      },
    });

    const response = await post(app, "/api/orchestrator/messages", token, {
      text: "message 21 without a summary",
    });

    expect(response.status).toBe(200);
    expect(existsSync(marker)).toBe(true);

    const body = (await response.json()) as {
      conversation: { messages: { content: string; kind: string }[] };
    };
    expect(body.conversation.messages[0]!.kind).toBe("note");
    expect(body.conversation.messages[1]!.content).toBe("message 21 without a summary");
    expect(body.conversation.messages.at(-1)!.content).toBe("continued");

    const oldSummary = db.getConversation(oldId)?.summary ?? "";
    expect(oldSummary).toContain("Fallback handoff");
    expect(oldSummary).toContain("request 0");
    expect(oldSummary).toContain(`Full transcript conversation id: ${oldId}`);
  });
});

describe("the handoff note", () => {
  it("renders as a muted divider, not a user bubble", () => {
    const html = renderToStaticMarkup(
      createElement(Turn, {
        message: {
          role: "assistant",
          kind: "note",
          content: "Continuing in a new chat — 20 messages carried over.",
        },
      }),
    );

    expect(html).toContain("Continuing in a new chat");
    expect(html).toContain('data-kind="note"');
    expect(html).toContain("text-ink-faint");
    expect(html).not.toContain("bg-[#f1f1f3]");
    expect(html).not.toContain("justify-end");
    expect(html).not.toContain("rounded-2xl");
  });
});
