import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;

function setup() {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: PORT });
  const headers = { host: HOST, "x-zelio-token": token, "content-type": "application/json" };
  const post = (path: string, body: unknown) =>
    app.request(`http://${HOST}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const get = (path: string) => app.request(`http://${HOST}${path}`, { headers });
  return { db, token, app, post, get };
}

describe("orchestrator thread routes", () => {
  it("creates a thread that lists only once it has started", async () => {
    const { db, post, get } = setup();
    const created = await post("/api/orchestrator/threads", {});
    expect(created.status).toBe(200);
    const { conversation } = (await created.json()) as { conversation: { id: string } };
    const listed = await get("/api/orchestrator/threads");
    const before = (await listed.json()) as { conversations: { id: string }[] };
    expect(before.conversations.map((t) => t.id)).not.toContain(conversation.id);
    db.appendMessage("assistant", "Hi, what should we build?", "message", conversation.id);
    const after = await get("/api/orchestrator/threads");
    const body = (await after.json()) as {
      conversations: { id: string; title: string; pinned: boolean }[];
    };
    expect(body.conversations.map((t) => t.id)).toContain(conversation.id);
    expect(body.conversations[0]?.title).toBe("New thread");
  });

  it("reuses an untouched thread instead of stacking another", async () => {
    const { db, post } = setup();
    const first = await post("/api/orchestrator/threads", {});
    const firstBody = (await first.json()) as { conversation: { id: string } };
    const second = await post("/api/orchestrator/threads", {});
    const secondBody = (await second.json()) as { conversation: { id: string } };
    expect(secondBody.conversation.id).toBe(firstBody.conversation.id);
    expect(db.listThreads()).toEqual([]);
  });

  it("creates a thread dedicated to an attached repo, and refuses other repos", async () => {
    const { db, post } = setup();
    db.addRepo({ name: "cloud", root: "/tmp/cloud" });
    const bad = await post("/api/orchestrator/threads", { repo: "nope" });
    expect(bad.status).toBe(400);
    const blank = await post("/api/orchestrator/threads", { repo: "  " });
    expect(blank.status).toBe(400);
    const created = await post("/api/orchestrator/threads", { repo: "cloud" });
    expect(created.status).toBe(200);
    const { conversation } = (await created.json()) as { conversation: { repo: string | null } };
    expect(conversation.repo).toBe("cloud");
    const home = await post("/api/orchestrator/threads", { repo: null });
    const homeBody = (await home.json()) as { conversation: { repo: string | null } };
    expect(homeBody.conversation.repo).toBeNull();
  });

  it("re-dedicates a fresh thread through meta, and locks the project once started", async () => {
    const { db, post } = setup();
    db.addRepo({ name: "cloud", root: "/tmp/cloud" });
    const thread = db.newConversation();
    const bad = await post("/api/orchestrator/threads/meta", {
      conversationId: thread.id,
      repo: "nope",
    });
    expect(bad.status).toBe(400);
    const blank = await post("/api/orchestrator/threads/meta", {
      conversationId: thread.id,
      repo: "  ",
    });
    expect(blank.status).toBe(400);
    const moved = await post("/api/orchestrator/threads/meta", {
      conversationId: thread.id,
      repo: "cloud",
    });
    expect(moved.status).toBe(200);
    const movedBody = (await moved.json()) as { conversation: { repo: string | null } };
    expect(movedBody.conversation.repo).toBe("cloud");
    db.appendMessage("user", "hello", "message", thread.id);
    const locked = await post("/api/orchestrator/threads/meta", {
      conversationId: thread.id,
      repo: null,
    });
    expect(locked.status).toBe(400);
  });

  it("reads one thread by id and 404s an unknown id", async () => {
    const { db, get } = setup();
    const thread = db.newConversation();
    const found = await get(`/api/orchestrator?conversationId=${thread.id}`);
    expect(found.status).toBe(200);
    const missing = await get("/api/orchestrator?conversationId=does-not-exist");
    expect(missing.status).toBe(404);
  });

  it("pins, renames and archives through meta, and 404s unknown threads", async () => {
    const { db, post } = setup();
    const thread = db.newConversation();
    const meta = await post("/api/orchestrator/threads/meta", {
      conversationId: thread.id,
      pinned: true,
      title: "Billing chat",
    });
    expect(meta.status).toBe(200);
    const body = (await meta.json()) as {
      conversation: { pinned: boolean; title: string; archived_at: string | null };
    };
    expect(body.conversation).toMatchObject({ pinned: true, title: "Billing chat" });
    const archived = await post("/api/orchestrator/threads/meta", {
      conversationId: thread.id,
      archived: true,
    });
    const archivedBody = (await archived.json()) as {
      conversation: { archived_at: string | null };
    };
    expect(archivedBody.conversation.archived_at).not.toBeNull();
    const missing = await post("/api/orchestrator/threads/meta", {
      conversationId: "nope",
      pinned: true,
    });
    expect(missing.status).toBe(404);
    const badEnv = await post("/api/orchestrator/threads/meta", {
      conversationId: thread.id,
      environment: "sideways",
    });
    expect(badEnv.status).toBe(400);
    const env = await post("/api/orchestrator/threads/meta", {
      conversationId: thread.id,
      environment: "worktree",
    });
    const envBody = (await env.json()) as { conversation: { environment: string } };
    expect(envBody.conversation.environment).toBe("worktree");
    const forked = await post("/api/orchestrator/threads/fork", {
      conversationId: thread.id,
    });
    expect(forked.status).toBe(200);
    const forkBody = (await forked.json()) as { conversation: { id: string } };
    expect(forkBody.conversation.id).not.toBe(thread.id);
    const forkMissing = await post("/api/orchestrator/threads/fork", { conversationId: "nope" });
    expect(forkMissing.status).toBe(404);
    const blank = await post("/api/orchestrator/threads/meta", {
      conversationId: thread.id,
      title: "   ",
    });
    expect(blank.status).toBe(400);
  });
});
