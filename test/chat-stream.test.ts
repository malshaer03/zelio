import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7404;
const HOST = `127.0.0.1:${PORT}`;
const FIXTURE = fileURLToPath(new URL("./fixtures/fake-harness.mjs", import.meta.url));

describe("chat mode stream", () => {
  it("streams reply deltas and finishes with a plain conversation, no draft cards", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, harness: FIXTURE });

    const response = await app.request(`http://${HOST}/api/orchestrator/chat/stream`, {
      method: "POST",
      headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
      body: JSON.stringify({ text: "hello there" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");

    const body = await response.text();
    const events = body
      .split("\n\n")
      .map((chunk) => chunk.replace(/^data:\s*/, ""))
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const deltas = events
      .filter((event) => event.type === "delta")
      .map((event) => String(event.text))
      .join("");
    expect(deltas.length).toBeGreaterThan(0);

    const done = events.find((event) => event.type === "done");
    expect(done).toBeDefined();
    const conversation = done?.conversation as {
      messages: { role: string; content: string }[];
      plan: { cards: unknown[]; questions: unknown[] } | null;
    };
    const assistant = conversation.messages.filter((m) => m.role === "assistant");
    // The fake harness made two tool calls before replying; they persist on
    // the turn so the transcript can show its expandable activity card.
    const lastAssistant = assistant.at(-1) as unknown as {
      actions?: { tool: string; label: string }[];
    };
    expect(lastAssistant.actions?.length).toBeGreaterThanOrEqual(2);
    expect(lastAssistant.actions?.[0]?.tool).toBe("read");
    expect(assistant.length).toBeGreaterThan(0);
    // Separation: a chat turn converses. It never drafts board cards.
    expect(conversation.plan?.cards ?? []).toEqual([]);
    expect(conversation.plan?.questions ?? []).toEqual([]);
    expect(assistant.at(-1)?.content.length).toBeGreaterThan(0);
  });
});
