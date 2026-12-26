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

  it("dedicates a thread to a project repo at creation, and forks keep it", () => {
    const db = new ZelioDb(":memory:");
    const home = db.newConversation();
    expect(db.listThreads().find((t) => t.id === home.id)?.repo).toBeNull();
    const dedicated = db.newConversation(undefined, "panel", "local", "cloud");
    expect(db.getConversation(dedicated.id)?.repo).toBe("cloud");
    expect(db.listThreads().find((t) => t.id === dedicated.id)?.repo).toBe("cloud");
    const fork = db.forkConversation(dedicated.id);
    expect(fork?.repo).toBe("cloud");
    expect(db.listThreads().find((t) => t.id === fork?.id)?.repo).toBe("cloud");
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

  it("links a ticket to its thread and surfaces the ticket's PR on the thread", () => {
    const db = new ZelioDb(":memory:");
    const thread = db.newConversation();
    const ticket = db.createTicket({ title: "Fix auth", conversation_id: thread.id });
    expect(ticket.conversation_id).toBe(thread.id);
    expect(db.listThreads()[0]?.pr_url).toBeNull();
    db.setPullRequest(ticket.id, "https://github.com/o/r/pull/42");
    expect(db.listThreads()[0]?.pr_url).toBe("https://github.com/o/r/pull/42");
  });

  it("stores how long a turn worked on its assistant message", () => {
    const db = new ZelioDb(":memory:");
    const thread = db.newConversation();
    db.appendMessage("user", "hello", "message", thread.id);
    db.appendMessage("assistant", "done", "message", thread.id, 66_000);
    const messages = db.getConversation(thread.id)?.messages ?? [];
    expect(messages[1]?.durationMs).toBe(66_000);
    expect(messages[0]?.durationMs).toBeUndefined();
  });

  it("forks a thread: same transcript, new thread, never pinned", () => {
    const db = new ZelioDb(":memory:");
    const thread = db.newConversation();
    db.appendMessage("user", "Fix the auth", "message", thread.id);
    db.appendMessage("assistant", "On it", "message", thread.id, 5_000);
    db.setThreadMeta(thread.id, { pinned: true, environment: "worktree" });
    const fork = db.forkConversation(thread.id);
    expect(fork).not.toBeNull();
    expect(fork?.id).not.toBe(thread.id);
    expect(fork?.title).toBe("Fix the auth (fork)");
    expect(fork?.pinned).toBe(false);
    expect(fork?.environment).toBe("worktree");
    expect(fork?.messages.map((m) => m.content)).toEqual(["Fix the auth", "On it"]);
    expect(db.forkConversation("nope")).toBeNull();
    const wizard = db.newTaskConversation();
    expect(db.forkConversation(wizard.id)).toBeNull();
  });
});
