import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";

describe("chat threads", () => {
  it("lists panel conversations and never wizard sessions", () => {
    const db = new ZelioDb(":memory:");
    const panel = db.newConversation();
    db.newTaskConversation();
    const threads = db.listThreads();
    expect(threads.map((t) => t.id)).toEqual([panel.id]);
    expect(threads[0]?.title).toBe("New thread");
    expect(threads[0]?.pinned).toBe(false);
    expect(threads[0]?.environment).toBe("local");
    expect(threads[0]?.archived_at).toBeNull();
  });

  it("titles a thread from its first user message, first line only", () => {
    const db = new ZelioDb(":memory:");
    const thread = db.newConversation();
    db.appendMessage("assistant", "Hi, what should we build?");
    expect(db.listThreads()[0]?.title).toBe("New thread");
    db.appendMessage("user", "Fix the auth\ntimeout please, it is slow");
    expect(db.listThreads()[0]?.title).toBe("Fix the auth");
    // A later user message never retitles.
    db.appendMessage("user", "Actually the login page");
    expect(db.listThreads()[0]?.title).toBe("Fix the auth");
    expect(db.getConversation(thread.id)?.title).toBe("Fix the auth");
  });

  it("pins, renames and archives a thread without deleting it", () => {
    const db = new ZelioDb(":memory:");
    const thread = db.newConversation();
    db.appendMessage("user", "hello");
    const pinned = db.setThreadMeta(thread.id, { pinned: true, title: "Renamed" });
    expect(pinned?.pinned).toBe(true);
    expect(pinned?.title).toBe("Renamed");
    const archived = db.setThreadMeta(thread.id, { archived: true });
    expect(archived?.archived_at).not.toBeNull();
    expect(db.listThreads().map((t) => t.id)).toEqual([thread.id]);
    const scoped = db.setThreadMeta(thread.id, { environment: "worktree" });
    expect(scoped?.environment).toBe("worktree");
    const restored = db.setThreadMeta(thread.id, { archived: false });
    expect(restored?.archived_at).toBeNull();
    expect(db.setThreadMeta("nope", { pinned: true })).toBeNull();
  });
});
