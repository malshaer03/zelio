import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";

describe("chat threads", () => {
  it("lists panel conversations and never wizard sessions", () => {
    const db = new ZelioDb(":memory:");
    const panel = db.newConversation();
    db.newTaskConversation();
    // A pristine panel thread has not started, so it does not list yet;
    // the wizard session never lists at all.
    expect(db.listThreads()).toEqual([]);
    db.appendMessage("user", "hello", "message", panel.id);
    const threads = db.listThreads();
    expect(threads.map((t) => t.id)).toEqual([panel.id]);
    expect(threads[0]?.title).toBe("hello");
    expect(threads[0]?.pinned).toBe(false);
    expect(threads[0]?.environment).toBe("local");
    expect(threads[0]?.archived_at).toBeNull();
  });

  it("lists a pristine thread once it starts or is pinned, never before", () => {
    const db = new ZelioDb(":memory:");
    const started = db.newConversation();
    const kept = db.newConversation();
    expect(db.listThreads()).toEqual([]);
    db.appendMessage("assistant", "Hi, what should we build?", "message", started.id);
    expect(db.listThreads().map((t) => t.id)).toEqual([started.id]);
    expect(db.listThreads()[0]?.title).toBe("New thread");
    const pinned = db.setThreadMeta(kept.id, { pinned: true });
    expect(pinned?.pinned).toBe(true);
    expect(db.listThreads().map((t) => t.id)).toEqual([kept.id, started.id]);
  });

  it("returns a summary for a meta patch on a pristine thread", () => {
    const db = new ZelioDb(":memory:");
    const thread = db.newConversation();
    const moved = db.setThreadMeta(thread.id, { repo: "cloud" });
    expect(moved?.id).toBe(thread.id);
    expect(moved?.repo).toBe("cloud");
    // Still pristine, so still unlisted until it starts.
    expect(db.listThreads()).toEqual([]);
  });

  it("newThread reuses the newest pristine thread and prunes the rest", () => {
    const db = new ZelioDb(":memory:");
    const stale = db.newConversation();
    const fresh = db.newConversation();
    const pinned = db.newConversation();
    db.setThreadMeta(pinned.id, { pinned: true });
    const planned = db.newConversation();
    db.setPlan({ reply: "Draft.", questions: [], cards: [] }, planned.id);
    const started = db.newConversation();
    db.appendMessage("user", "real thread", "message", started.id);

    const thread = db.newThread("worktree", "cloud");
    expect(thread.id).toBe(fresh.id);
    expect(thread.environment).toBe("worktree");
    expect(thread.repo).toBe("cloud");
    expect(db.getConversation(stale.id)).toBeNull();
    // Deliberate threads survive: pinned, planned, and started.
    expect(db.getConversation(pinned.id)?.id).toBe(pinned.id);
    expect(db.getConversation(planned.id)?.id).toBe(planned.id);
    expect(db.listThreads().map((t) => t.id)).toEqual(
      expect.arrayContaining([pinned.id, planned.id, started.id]),
    );
    expect(db.listThreads().map((t) => t.id)).not.toContain(fresh.id);
    // Clicking New thread again reuses the same draft instead of stacking.
    expect(db.newThread().id).toBe(fresh.id);
  });

  it("dedicates a thread to a project repo at creation, and forks keep it", () => {
    const db = new ZelioDb(":memory:");
    const home = db.newConversation();
    db.appendMessage("user", "home chat", "message", home.id);
    expect(db.listThreads().find((t) => t.id === home.id)?.repo).toBeNull();
    const dedicated = db.newConversation(undefined, "panel", "local", "cloud");
    db.appendMessage("user", "cloud chat", "message", dedicated.id);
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
    db.appendMessage("user", "fix auth", "message", thread.id);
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
