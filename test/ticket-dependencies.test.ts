import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb, type Ticket } from "../src/db/db.js";
import { OUTPUT_CONTRACT } from "../src/orchestrator/contract.js";
import { assignIds, normaliseCard, renderDraft } from "../src/orchestrator/runtime.js";
import type { DraftCard, Plan } from "../src/orchestrator/types.js";
import { inDependencyOrder, withTicketIds } from "../src/run/dependencies.js";
import type { AgentEvent, AgentRuntime } from "../src/run/types.js";
import { worktreePath } from "../src/run/worktree.js";
import { createApp, type AppOptions } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { TicketPanel } from "../src/web/components/ticket-panel.js";
import type { Ticket as WebTicket } from "../src/web/lib/api.js";

/**
 * A card that builds on other cards waits in Todo until their pull requests are
 * merged. These drive the real routes, allocator and merge watcher, with a fake
 * `gh` standing in for GitHub and a real temp repo under the worktrees.
 */

const PORT = 7480;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

function tempDir(prefix = "zelio-deps-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    env: GIT_ENV,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function repo(): string {
  const dir = tempDir("zelio-deps-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a repo\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

function repoWithOrigin(): { root: string; origin: string } {
  const root = repo();
  const origin = tempDir("zelio-deps-origin-");
  git(origin, "init", "-q", "--bare", "-b", "main");
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "-q", "-u", "origin", "main");
  return { root, origin };
}

/** A merge as GitHub makes it: main moves on origin, the local checkout does not. */
function mergeOnOrigin(origin: string, file: string): void {
  const clone = tempDir("zelio-deps-clone-");
  git(clone, "clone", "-q", "-b", "main", origin, ".");
  writeFileSync(join(clone, file), "merged work\n");
  git(clone, "add", ".");
  git(clone, "commit", "-qm", `add ${file}`);
  git(clone, "push", "-q", "origin", "main");
}

const prUrl = (number: number) => `https://github.com/example/repo/pull/${number}`;

/** Every pull request is open until a test says otherwise. */
function fakeGh() {
  const dir = tempDir("zelio-deps-gh-");
  const command = join(dir, "gh");
  const log = join(dir, "calls");
  writeFileSync(
    command,
    `#!/bin/sh
n="\${3##*/}"
echo "$n" >> ${JSON.stringify(log)}
state=$(cat ${JSON.stringify(dir)}/"state-$n" 2>/dev/null || echo OPEN)
printf '{"state":"%s","url":"%s"}\\n' "$state" "$3"
`,
  );
  chmodSync(command, 0o755);
  return {
    command,
    set: (number: number, state: "MERGED" | "CLOSED") =>
      writeFileSync(join(dir, `state-${number}`), state),
    asked: (number: number) =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line === String(number)).length
        : 0,
  };
}

/** Each run waits until the board cancels or settles it. */
function controlledRuntime() {
  const spawned: Array<{ release?: () => void }> = [];
  const runtime: AgentRuntime = {
    spawn() {
      const state = { aborted: false, release: undefined as (() => void) | undefined };
      spawned.push(state);
      return {
        get aborted() {
          return state.aborted;
        },
        abort() {
          state.aborted = true;
          state.release?.();
        },
        events: (async function* (): AsyncGenerator<AgentEvent> {
          yield {
            type: "tool_start",
            tool: "read",
            args: { path: "README.md" },
            label: "Reading README.md",
          };
          await new Promise<void>((resolve) => {
            state.release = resolve;
            if (state.aborted) resolve();
          });
          yield { type: "exit", code: null, stderr: "", timedOut: false };
        })(),
      };
    },
  };
  return { runtime, spawned };
}

function board(options: Partial<AppOptions> = {}) {
  const db = options.db ?? new ZelioDb(":memory:");
  const token = generateToken();
  const gh = fakeGh();
  const control = controlledRuntime();
  const root = options.repoRoot ?? repo();
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    runtime: control.runtime,
    ghCommand: gh.command,
    mergePollMs: 20,
    maxRunning: 4,
    ...options,
  });

  const request = (method: string, path: string, body?: unknown) =>
    app.request(`http://${HOST}${path}`, {
      method,
      headers: {
        host: HOST,
        origin: ORIGIN,
        "x-zelio-token": token,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const create = async (title: string, extra: Record<string, unknown> = {}) => {
    const response = await request("POST", "/api/tickets", {
      title,
      goal: `Finish ${title}`,
      out_of_scope: "Everything else",
      acceptance: `${title} passes its check`,
      likely_files: ["README.md"],
      ...extra,
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { ticket: Ticket }).ticket;
  };

  const confirm = async (id: string) => {
    const response = await request("POST", `/api/tickets/${id}/confirm`, {});
    expect(response.status).toBe(200);
    return ((await response.json()) as { ticket: Ticket }).ticket;
  };

  const move = (id: string, to: string) => request("POST", `/api/tickets/${id}/transition`, { to });

  /** The state a run leaves behind: a diff waiting on its pull request. */
  const toReview = async (id: string, pr: number) => {
    expect((await move(id, "review")).status).toBe(200);
    db.setPullRequest(id, prUrl(pr));
  };

  /** Three confirmed cards, the third waiting on the first two. */
  const threeCards = async () => {
    const one = await create("Add the store");
    const two = await create("Add the route");
    const three = await create("Add the page", { depends_on: [one.id, two.id] });
    const confirmed = [await confirm(one.id), await confirm(two.id), await confirm(three.id)];
    return { one, two, three, confirmed };
  };

  const visited = new Map<string, Set<string>>();
  db.onChange((event) => {
    if (event.type !== "ticket_updated") return;
    const states = visited.get(event.ticket.id) ?? new Set<string>();
    visited.set(event.ticket.id, states.add(event.ticket.state));
  });

  cleanups.push(async () => {
    for (const ticket of db.listTickets()) {
      if (ticket.state === "in_progress") await move(ticket.id, "cancelled");
    }
  });

  const state = (id: string) => db.getTicket(id)?.state;
  const comments = (id: string) =>
    db
      .listComments(id)
      .filter((comment) => comment.type === "system")
      .map((comment) => comment.text);

  return {
    db,
    root,
    gh,
    control,
    request,
    create,
    confirm,
    move,
    toReview,
    threeCards,
    state,
    comments,
    visited,
  };
}

async function waitFor(check: () => void): Promise<void> {
  await vi.waitFor(check, { timeout: 15_000, interval: 10 });
}

/** Lets the merge watcher look at an open pull request a few more times. */
async function morePasses(gh: ReturnType<typeof fakeGh>, pr: number): Promise<void> {
  const before = gh.asked(pr);
  await waitFor(() => expect(gh.asked(pr)).toBeGreaterThanOrEqual(before + 3));
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

describe("holding a dependent ticket", () => {
  it("queues the first two, holds the third until both merge, then starts it on the merged main", async () => {
    const { root, origin } = repoWithOrigin();
    const b = board({ repoRoot: root });
    const { one, two, three, confirmed } = await b.threeCards();

    expect(confirmed.map((ticket) => ticket.state)).toEqual(["in_progress", "in_progress", "todo"]);
    expect(confirmed[2]!.depends_on).toEqual([one.id, two.id]);
    expect(b.control.spawned).toHaveLength(2);

    await b.toReview(one.id, 1);
    await b.toReview(two.id, 2);
    mergeOnOrigin(origin, "store.txt");
    b.gh.set(1, "MERGED");
    await waitFor(() => expect(b.state(one.id)).toBe("done"));
    await morePasses(b.gh, 2);
    expect(b.state(three.id)).toBe("todo");
    expect(b.db.latestAgentRun(three.id)).toBeNull();

    const localMain = git(root, "rev-parse", "main");
    mergeOnOrigin(origin, "route.txt");
    b.gh.set(2, "MERGED");

    // Nothing below asks the board to move the third card.
    await waitFor(() => {
      expect(b.state(three.id)).toBe("in_progress");
      expect(b.db.latestAgentRun(three.id)?.state).toBe("running");
    });
    expect(b.control.spawned).toHaveLength(3);
    expect([...b.visited.get(three.id)!]).toEqual(["todo", "queued", "in_progress"]);
    expect(b.comments(three.id)).toContain(`Dependencies merged (${one.id}, ${two.id}). Queued.`);

    // Its checkout holds both merges, without the board touching local main.
    const checkout = worktreePath(root, three.id);
    expect(existsSync(join(checkout, "store.txt"))).toBe(true);
    expect(existsSync(join(checkout, "route.txt"))).toBe(true);
    expect(git(root, "rev-parse", "main")).toBe(localMain);
    expect(() => git(checkout, "rev-parse", "--abbrev-ref", "@{upstream}")).toThrow();
  }, 60_000);

  it("keeps waiting while main cannot be fetched, and starts once it can", async () => {
    const { root, origin } = repoWithOrigin();
    const b = board({ repoRoot: root });
    const { one, two, three } = await b.threeCards();
    await b.toReview(one.id, 1);
    await b.toReview(two.id, 2);
    git(root, "remote", "set-url", "origin", join(root, "no-such-remote"));

    b.gh.set(1, "MERGED");
    b.gh.set(2, "MERGED");
    await waitFor(() =>
      expect(b.comments(three.id).join("\n")).toContain("main could not be fetched"),
    );
    expect(b.state(three.id)).toBe("todo");
    expect(b.control.spawned).toHaveLength(2);

    git(root, "remote", "set-url", "origin", origin);
    await waitFor(() => expect(b.state(three.id)).toBe("in_progress"));
    expect(
      b.comments(three.id).filter((text) => text.includes("could not be fetched")),
    ).toHaveLength(1);
  }, 60_000);

  it("stays in Todo and names a dependency whose pull request was closed", async () => {
    const b = board();
    const { one, two, three } = await b.threeCards();
    await b.toReview(one.id, 1);
    await b.toReview(two.id, 2);

    b.gh.set(1, "CLOSED");
    await waitFor(() => expect(b.db.getTicket(one.id)).toBeNull());
    await morePasses(b.gh, 2);
    b.gh.set(2, "MERGED");
    await waitFor(() => expect(b.state(two.id)).toBe("done"));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(b.comments(three.id)).toEqual([
      `Still waiting on ${one.id} "Add the store": its pull request was closed without merging. This ticket will not start on its own.`,
    ]);
    expect(b.state(three.id)).toBe("todo");
    expect(b.db.latestAgentRun(three.id)).toBeNull();
    expect(b.control.spawned).toHaveLength(2);
    expect(b.visited.get(three.id)?.has("blocked")).toBe(false);
  }, 60_000);

  it("names a dependency that was cancelled, deleted or moved to Complete unmerged", async () => {
    const b = board({ mergePollMs: 0 });
    const cancelled = await b.create("Cancelled part");
    const deleted = await b.create("Deleted part");
    const unmerged = await b.create("Unmerged part");
    const waiting = await b.create("Waits on all", {
      depends_on: [cancelled.id, deleted.id, unmerged.id],
    });
    for (const ticket of [cancelled, deleted, unmerged, waiting]) await b.confirm(ticket.id);

    await b.move(cancelled.id, "cancelled");
    await b.request("DELETE", `/api/tickets/${deleted.id}`);
    await b.toReview(unmerged.id, 3);
    expect((await b.move(unmerged.id, "done")).status).toBe(200);
    expect((await b.request("POST", "/api/tickets/archive-done", {})).status).toBe(200);

    const said = b.comments(waiting.id);
    expect(said).toHaveLength(3);
    expect(said[0]).toContain(`${cancelled.id} "Cancelled part": it was cancelled`);
    expect(said[1]).toContain(`${deleted.id} "Deleted part": it was deleted from the board`);
    expect(said[2]).toContain(`${unmerged.id} "Unmerged part": it was moved to Complete without`);
    expect(b.state(waiting.id)).toBe("todo");
    expect(b.db.latestAgentRun(waiting.id)).toBeNull();
  }, 60_000);

  it("names a dependency archived with its repository", async () => {
    const b = board({ mergePollMs: 0, maxRunning: 0 });
    b.db.addRepo({ name: "side", root: repo() });
    const side = await b.create("Side part", { board: "side" });
    const waiting = await b.create("Home part", { depends_on: [side.id] });
    await b.confirm(waiting.id);

    expect((await b.request("DELETE", "/api/repos/side")).status).toBe(200);

    expect(b.comments(waiting.id).join("\n")).toContain(
      `${side.id} "Side part": it was archived without a merged pull request`,
    );
    expect(b.state(waiting.id)).toBe("todo");
  });

  it("after a restart, releases only the cards whose dependencies really merged", async () => {
    // The board stopped between recording the merge and queueing what waited.
    const db = new ZelioDb(":memory:");
    const landed = db.createTicket({ title: "Merged", state: "review" });
    db.transition(landed.id, "done", { merged_at: new Date().toISOString() });
    const byHand = db.createTicket({ title: "Done, never merged", state: "done" });
    const spec = {
      goal: "g",
      out_of_scope: "o",
      acceptance: "a",
      likely_files: ["README.md"],
      state: "todo" as const,
    };
    const ready = db.createTicket({ ...spec, title: "Ready", depends_on: [landed.id] });
    const held = db.createTicket({ ...spec, title: "Held", depends_on: [byHand.id] });

    // No request at all: the watcher's first pass is what finds it.
    const b = board({ db });

    await waitFor(() => expect(b.state(ready.id)).toBe("in_progress"));
    expect(b.state(held.id)).toBe("todo");
    expect(b.db.latestAgentRun(held.id)).toBeNull();
  });

  it("lets a person start a waiting card by hand", async () => {
    const b = board({ mergePollMs: 0, maxRunning: 1 });
    const first = await b.create("Takes the slot");
    const never = await b.create("Not merged yet");
    const waiting = await b.create("Started by hand", { depends_on: [never.id] });
    await b.confirm(first.id);
    await b.confirm(waiting.id);

    // The cap still holds, and a refused start leaves the card waiting.
    expect((await b.move(waiting.id, "in_progress")).status).toBe(409);
    expect(b.state(waiting.id)).toBe("todo");

    await b.move(first.id, "cancelled");
    // The slot is free once the cancelled run has stopped.
    await vi.waitFor(
      async () => expect((await b.move(waiting.id, "in_progress")).status).toBe(200),
      { timeout: 15_000, interval: 10 },
    );
    expect(b.state(waiting.id)).toBe("in_progress");
    expect(b.db.getTicket(waiting.id)?.profile).toBe("developer");
    expect(b.db.latestAgentRun(waiting.id)?.state).toBe("running");

    // Queueing by hand overrides the wait too, and starts when a slot frees up.
    const queued = await b.create("Queued by hand", { depends_on: [never.id] });
    await b.confirm(queued.id);
    expect((await b.move(queued.id, "queued")).status).toBe(200);
    expect(b.state(queued.id)).toBe("queued");
    await b.move(waiting.id, "cancelled");
    await waitFor(() => expect(b.state(queued.id)).toBe("in_progress"));
  }, 60_000);

  it("leaves cards without dependencies as they were", async () => {
    const b = board({ mergePollMs: 0 });
    const plain = await b.create("No dependencies");
    expect((await b.confirm(plain.id)).state).toBe("in_progress");

    const parked = await b.create("Parked by someone else");
    b.db.confirmTicket(parked.id);
    expect((await b.move(parked.id, "in_progress")).status).toBe(409);
    expect(b.state(parked.id)).toBe("todo");
  });

  it("refuses a dependency that is not a ticket instead of dropping it", async () => {
    const b = board({ mergePollMs: 0 });
    const response = await b.request("POST", "/api/tickets", {
      title: "Bad link",
      depends_on: ["c1"],
    });
    expect(response.status).toBe(400);
    expect(b.db.listTickets()).toEqual([]);
  });

  it("links the tickets an Auto request is split into", async () => {
    const complete = {
      goal: "g",
      out_of_scope: "o",
      acceptance: "a",
      likely_files: ["README.md"],
      rationale: "",
      assumed: [],
      decided: [],
    };
    const b = board({
      mergePollMs: 0,
      plan: async (_messages, _brief, draft) => ({
        reply: "",
        questions: [],
        cards: [
          { ...complete, id: draft!.cards[0]!.id, title: "Page", depends_on: ["c1"] },
          { ...complete, id: "c1", title: "Store" },
        ],
      }),
    });
    const created = await b.request("POST", "/api/tickets", {
      title: "Page",
      goal: "A page backed by a store",
      quick: true,
    });
    const { ticket } = (await created.json()) as { ticket: Ticket };
    await b.confirm(ticket.id);

    await waitFor(() => {
      const store = b.db.listTickets().find((item) => item.title === "Store");
      expect(store?.state).toBe("in_progress");
      expect(b.db.getTicket(ticket.id)?.depends_on).toEqual([store!.id]);
    });
    expect(b.state(ticket.id)).toBe("todo");
    expect(b.db.latestAgentRun(ticket.id)).toBeNull();
  }, 60_000);
});

const draft = (id: string, depends_on?: string[]): DraftCard => ({
  id,
  title: `Card ${id}`,
  goal: "g",
  out_of_scope: "o",
  acceptance: "a",
  likely_files: ["README.md"],
  rationale: "",
  assumed: [],
  decided: [],
  ...(depends_on ? { depends_on } : {}),
});

const plan = (cards: DraftCard[]): Plan => ({ reply: "", questions: [], cards });

describe("dependencies in a planner draft", () => {
  it("tells the planner about the field and keeps what it writes", () => {
    expect(OUTPUT_CONTRACT).toContain("`depends_on`: ids of other cards in this block");
    expect(normaliseCard({ ...draft("c3"), depends_on: [" c1 ", "", "c2"] }).depends_on).toEqual([
      "c1",
      "c2",
    ]);
    expect(normaliseCard(draft("c1"))).not.toHaveProperty("depends_on");
    expect(renderDraft(plan([draft("c1"), draft("c2", ["c1"])]))).toContain("depends_on: c1");
  });

  it("follows the server's card ids and drops links that could never be met", () => {
    const first = assignIds(
      plan([draft("a"), draft("b"), draft("z", ["a", "b", "z", "nowhere"])]),
      null,
    );
    expect(first.cards.map((card) => card.depends_on)).toEqual([
      undefined,
      undefined,
      ["c1", "c2"],
    ]);
    // The board assigns ids a second time before it stores the draft.
    expect(assignIds(first, null)).toEqual(first);

    const loop = assignIds(plan([draft("a", ["b"]), draft("b", ["c"]), draft("c", ["a"])]), null);
    expect(loop.cards.map((card) => card.depends_on)).toEqual([["c2"], ["c3"], undefined]);
  });

  it("creates a card after the ones it waits for and names their tickets", () => {
    const ordered = inDependencyOrder([draft("c1", ["c3"]), draft("c2"), draft("c3")]);
    expect(ordered.map((card) => card.id)).toEqual(["c3", "c1", "c2"]);
    const ids = new Map([["c3", "T-3"]]);
    expect(withTicketIds(ordered[1]!, ids).depends_on).toEqual(["T-3"]);
    // A card removed from the draft has no ticket to wait for.
    expect(withTicketIds(draft("c4", ["gone"]), ids).depends_on).toBeUndefined();
  });
});

describe("the waiting ticket's panel", () => {
  const webTicket = (id: string, patch: Partial<WebTicket> = {}): WebTicket => ({
    id,
    title: `Title of ${id}`,
    goal: "g",
    out_of_scope: "o",
    acceptance: "a",
    likely_files: ["README.md"],
    attachments: [],
    verify: [],
    state: "in_progress",
    profile: null,
    blocker_kind: null,
    blocker_reason: null,
    blocker_unblock: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    confirmed_at: null,
    ...patch,
  });
  const waiting = webTicket("T-c", { state: "todo", depends_on: ["T-a", "T-b"] });
  const render = (boardTickets: WebTicket[], ticket = waiting) =>
    renderToStaticMarkup(
      createElement(TicketPanel, { ticket, comments: [], boardTickets, onClose: () => undefined }),
    );

  it("names the tickets it waits on until each one merges", () => {
    const both = render([webTicket("T-a"), webTicket("T-b")]);
    expect(both).toContain("Waiting on");
    expect(both).toContain("Title of T-a");
    expect(both).toContain("Title of T-b");

    const one = render([
      webTicket("T-a", { state: "done", merged_at: "2026-12-01T01:00:00Z" }),
      webTicket("T-b"),
    ]);
    expect(one).not.toContain("Title of T-a");
    expect(one).toContain("Title of T-b");
  });

  it("says why it will not start, and says nothing once it has left Todo", () => {
    const stuck = render([webTicket("T-a", { state: "cancelled" }), webTicket("T-b")]);
    expect(stuck).toContain("it was cancelled");
    expect(stuck).toContain("This ticket will not start on its own.");

    const started = render([webTicket("T-a")], { ...waiting, state: "in_progress" });
    expect(started).not.toContain("data-ticket-waiting");
  });
});
