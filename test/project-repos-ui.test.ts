// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/web/App.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}
class QuietWebSocket {
  addEventListener(): void {}
  close(): void {}
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const profile = {
  name: "developer",
  harness: "",
  model: "",
  thinking: "low",
  touchesRepo: true,
  extraPrompt: "",
};

const ticket = (body: Record<string, unknown>) => ({
  goal: "",
  out_of_scope: "",
  acceptance: "",
  likely_files: [],
  context: [],
  verify: [],
  attachments: [],
  profile: null,
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  prepare_error: null,
  state: "todo",
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  confirmed_at: null,
  ...body,
});

const addedApi = { name: "api", root: "/work/api", added_at: "2026-11-01T00:00:00.000Z" };

interface Fixture {
  folderPicker?: boolean;
  pickedPath?: string | null;
  pickerError?: string;
  repos: Array<{ name: string; root: string; added_at: string }>;
  home?: { name: string; root: string } | null;
  reposError?: boolean;
  malformedRepos?: boolean;
  /** A phone reached through the cloud relay: /api/me answers with a tunnel principal. */
  remote?: boolean;
  tickets: Array<Record<string, unknown>>;
  /** The answer to POST /api/repos; defaults to adding the repo. */
  addResponse?: (body: { path: string }) => Response;
}

/**
 * Mounts App at a hash route with `/api/*` stubbed the way the Mac answers:
 * the repo list is read from `fixture.repos`, and a successful add appends to it.
 */
describe("added repos, through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let posts: Array<{ path: string; body: Record<string, unknown> }>;
  let fixture: Fixture;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.localStorage.removeItem("zelio.repoFilter");
    posts = [];
    fixture = { repos: [], tickets: [] };
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal("WebSocket", QuietWebSocket);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        if (path === "/api/repos/pick-folder" && init?.method === "POST") {
          return fixture.pickerError
            ? json({ error: fixture.pickerError }, 500)
            : json({ path: fixture.pickedPath ?? null });
        }
        if (path === "/api/repos" && init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as { path: string };
          posts.push({ path: body.path, body });
          if (fixture.addResponse) return fixture.addResponse(body);
          const repo = { name: "web", root: body.path, added_at: new Date().toISOString() };
          fixture.repos = [...fixture.repos, repo];
          return json({ repo }, 201);
        }
        if (init?.method === "POST") return json({});
        switch (path) {
          case "/api/me":
            return fixture.remote
              ? json({
                  principal: { kind: "tunnel", boardId: "board-1" },
                  capabilities: [],
                  build: "test",
                })
              : json({ principal: { kind: "local" }, capabilities: [], build: "test" });
          case "/api/repos":
            return fixture.reposError
              ? json({ error: "unavailable" }, 500)
              : fixture.malformedRepos
                ? json({})
                : json({
                    home:
                      fixture.home === undefined
                        ? { name: "zelio", root: "/work/zelio" }
                        : fixture.home,
                    repos: fixture.repos,
                    folderPicker: fixture.folderPicker,
                  });
          case "/api/snapshot":
            return json({
              rev: 1,
              tickets: fixture.tickets,
              runs: {},
              costs: {},
              turnStatus: null,
              runStatuses: [],
              serverTime: new Date().toISOString(),
            });
          case "/api/profiles":
            return json({ profiles: [profile] });
          case "/api/orchestrator":
            return json({ conversation: { messages: [], plan: null } });
          case "/api/workflows":
            return json({ workflows: {} });
          case "/api/settings":
            return json({
              settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true },
            });
          case "/api/repo":
            // The tunnel allowlist does not carry /api/repo, so a phone is refused.
            return fixture.remote
              ? json({ error: "not served through the tunnel" }, 403)
              : json({ name: "zelio", indexing: false, index: null });
          case "/api/voice":
            return json({
              ready: false,
              bin: "",
              server: "",
              model: "",
              canPrepare: false,
              reason: null,
            });
          case "/api/setup":
            return json({
              setup: {
                version: 1,
                harness: "pi",
                effectiveHarness: "pi",
                completedAt: null,
              },
            });
          default:
            return json({});
        }
      }),
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.removeItem("zelio.repoFilter");
  });

  const mount = async (hash: string) => {
    window.location.hash = hash;
    await act(async () => {
      root.render(createElement(App));
    });
  };

  const buttonNamed = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);

  /** The dashed grid tile; its text starts with the label and carries a hint, so it is not the form's button. */
  const tileButton = () =>
    [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Pick a folder to add it to Repositories."),
    );

  const filterOptions = () =>
    [...container.querySelectorAll<HTMLOptionElement>("#repo-filter option")].map(
      (option) => option.value,
    );

  /** How many times the app asked the Mac for GET /api/repos. */
  const repoReads = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(
        ([input]) => new URL(String(input), window.location.href).pathname === "/api/repos",
      ).length;

  const typeInto = (field: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("keeps the board accessible and offers Projects when no repository exists", async () => {
    fixture.home = null;
    await mount("#/board");

    await vi.waitFor(() => expect(buttonNamed("Add a project")).toBeTruthy(), { timeout: 15_000 });
    expect(window.location.hash).toBe("#/board");
    expect(container.textContent).toContain("No projects yet");
    act(() => buttonNamed("Add a project")!.click());
    expect(window.location.hash).toBe("#/projects");
    act(() => {
      window.location.hash = "#/board";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await vi.waitFor(() => expect(buttonNamed("Add a project")).toBeTruthy(), { timeout: 15_000 });
    expect(window.location.hash).toBe("#/board");
  });

  it("keeps a local board with attached repos when its launch folder is not a repository", async () => {
    fixture.home = null;
    fixture.repos = [addedApi];
    await mount("#/board");

    await vi.waitFor(() => expect(container.textContent).toContain("New Task"), {
      timeout: 15_000,
    });
    expect(window.location.hash).toBe("#/board");
    expect(container.textContent).not.toContain("This folder is not a Git repository");
  });

  it("does not treat a failed repos request as confirmation of no home repository", async () => {
    fixture.reposError = true;
    await mount("#/board");
    await vi.waitFor(() => expect(container.textContent).toContain("Could not load repositories"), {
      timeout: 15_000,
    });
    expect(window.location.hash).toBe("#/board");
    expect(container.textContent).not.toContain("No projects yet");
    fixture.reposError = false;
    await act(async () => buttonNamed("Retry")!.click());
    await vi.waitFor(
      () => expect(container.textContent).not.toContain("Could not load repositories"),
      { timeout: 15_000 },
    );
  });

  it("treats malformed responses as errors, not an empty repository list", async () => {
    fixture.malformedRepos = true;
    await mount("#/board");
    await vi.waitFor(() => expect(container.textContent).toContain("Could not load repositories"), {
      timeout: 15_000,
    });
    expect(container.textContent).not.toContain("No projects yet");
    act(() => {
      window.location.hash = "#/projects";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(container.textContent).not.toContain("This folder is not a Git repository");
  });

  it("returns to the board after adding the first repo to a non-git launch folder", async () => {
    fixture.home = null;
    await mount("#/projects");
    typeInto(container.querySelector<HTMLInputElement>("#add-repo-path")!, "/work/api");

    await act(async () => buttonNamed("Add repo")!.click());

    await vi.waitFor(() => expect(window.location.hash).toBe("#/board"), { timeout: 15_000 });
    expect(container.textContent).toContain("To Do");
    expect(container.textContent).not.toContain("This folder is not a Git repository");
    expect(container.querySelector('[aria-label="Open Zelio board"]')).toBeNull();
  });

  it("lists the home repo and an added repo on the projects page, and adds one", async () => {
    fixture.repos = [addedApi];
    await mount("#/projects");

    await vi.waitFor(() => expect(container.textContent).toContain("Repositories"), {
      timeout: 15_000,
    });
    const list = container.querySelector("ul");
    expect(list?.textContent).toContain("zelio");
    expect(list?.textContent).toContain("Home");
    expect(list?.textContent).toContain("/work/api");
    expect(container.querySelector('[aria-label="Remove api"]')).toBeTruthy();
    expect(container.querySelector('[aria-label="Remove zelio"]')).toBeNull();

    const field = container.querySelector<HTMLInputElement>("#add-repo-path")!;
    typeInto(field, "/work/web");
    await act(async () => {
      buttonNamed("Add repo")!.click();
    });

    await vi.waitFor(() => expect(container.querySelector("ul")?.textContent).toContain("web"), {
      timeout: 15_000,
    });
    expect(posts).toEqual([{ path: "/work/web", body: { path: "/work/web" } }]);
    expect(container.querySelector<HTMLInputElement>("#add-repo-path")?.value).toBe("");
  });

  it("shows the server's refusal inline when the repo is already on the board", async () => {
    fixture.repos = [addedApi];
    fixture.addResponse = () => json({ error: "that repo is already on this board" }, 409);
    await mount("#/projects");

    await vi.waitFor(() => expect(buttonNamed("Add repo")).toBeTruthy(), { timeout: 15_000 });
    typeInto(container.querySelector<HTMLInputElement>("#add-repo-path")!, "/work/api");
    await act(async () => {
      buttonNamed("Add repo")!.click();
    });

    await vi.waitFor(
      () => {
        const alert = container.querySelector('[role="alert"]');
        expect(alert?.textContent).toContain("already on this board");
      },
      { timeout: 15_000 },
    );
    expect(posts).toHaveLength(1);
  });

  it("picks a macOS repository without typing and retains it after reloading App", async () => {
    fixture.folderPicker = true;
    fixture.pickedPath = "/work/web";
    await mount("#/projects");
    expect(container.querySelector("#add-repo-path")).toBeNull();
    await act(async () => buttonNamed("Add repo")!.click());
    expect(fetch).toHaveBeenCalledWith(
      "/api/repos/pick-folder",
      expect.objectContaining({ method: "POST" }),
    );
    expect(posts).toEqual([{ path: "/work/web", body: { path: "/work/web" } }]);
    expect(container.querySelector("ul")?.textContent).toContain("/work/web");
    act(() => root.unmount());
    root = createRoot(container);
    await mount("#/projects");
    expect(container.querySelector("ul")?.textContent).toContain("/work/web");
  });

  it("cancels the picker without an add request or list change", async () => {
    fixture.folderPicker = true;
    fixture.repos = [addedApi];
    await mount("#/projects");
    const before = container.querySelector("ul")?.textContent;
    await act(async () => buttonNamed("Add repo")!.click());
    expect(fetch).toHaveBeenCalledWith(
      "/api/repos/pick-folder",
      expect.objectContaining({ method: "POST" }),
    );
    expect(posts).toEqual([]);
    expect(container.querySelector("ul")?.textContent).toBe(before);
    expect(buttonNamed("Add repo")?.disabled).toBe(false);
  });

  it.each(["not a git repository", "already attached to this board", "has a board running"])(
    "shows picker selection refusal: %s",
    async (error) => {
      fixture.folderPicker = true;
      fixture.pickedPath = "/work/web";
      fixture.addResponse = () => json({ error }, 409);
      await mount("#/projects");
      await act(async () => buttonNamed("Add repo")!.click());
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(error);
      expect(posts).toHaveLength(1);
      expect(fixture.repos).toEqual([]);
      expect(container.querySelector("ul")?.textContent).not.toContain("/work/web");
    },
  );

  it("opens the picker from the dashed Add repo tile and adds the chosen repo", async () => {
    fixture.folderPicker = true;
    fixture.pickedPath = "/work/web";
    await mount("#/projects");
    const tile = tileButton();
    expect(tile).toBeTruthy();
    await act(async () => tile!.click());
    expect(fetch).toHaveBeenCalledWith(
      "/api/repos/pick-folder",
      expect.objectContaining({ method: "POST" }),
    );
    expect(posts).toEqual([{ path: "/work/web", body: { path: "/work/web" } }]);
    expect(container.querySelector("ul")?.textContent).toContain("/work/web");
  });

  it("focuses the path field from the Add repo tile when no picker is available", async () => {
    await mount("#/projects");
    await act(async () => tileButton()!.click());
    expect(document.activeElement).toBe(container.querySelector("#add-repo-path"));
    expect(posts).toEqual([]);
  });

  it("shows the picker's refusal from the tile inline and leaves the list unchanged", async () => {
    fixture.folderPicker = true;
    fixture.pickedPath = "/work/api";
    fixture.repos = [addedApi];
    fixture.addResponse = () => json({ error: "that repo is already on this board" }, 409);
    await mount("#/projects");
    const before = container.querySelector("ul")?.textContent;
    await act(async () => tileButton()!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "already on this board",
    );
    expect(container.querySelector("ul")?.textContent).toBe(before);
  });

  it("shows picker failures and allows retry without adding", async () => {
    fixture.folderPicker = true;
    fixture.pickerError = "Could not open the folder picker.";
    await mount("#/projects");
    await act(async () => buttonNamed("Add repo")!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(fixture.pickerError);
    expect(posts).toEqual([]);
    expect(buttonNamed("Add repo")?.disabled).toBe(false);
  });

  it("marks each card with its repo and filters the board to one repo", async () => {
    fixture.repos = [addedApi];
    fixture.tickets = [
      ticket({ id: "T-1", title: "Home ticket" }),
      ticket({ id: "T-2", title: "API ticket", repo: "api" }),
    ];
    await mount("#/board");

    await vi.waitFor(() => expect(container.textContent).toContain("API ticket"), {
      timeout: 15_000,
    });
    expect(container.querySelector('[data-repo-chip="api"]')).toBeTruthy();
    expect(container.querySelector('[data-repo-chip="zelio"]')).toBeTruthy();

    const filter = container.querySelector<HTMLSelectElement>("#repo-filter")!;
    expect(filter).toBeTruthy();
    act(() => {
      filter.value = "api";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await vi.waitFor(() => expect(container.textContent).not.toContain("Home ticket"), {
      timeout: 15_000,
    });
    expect(container.textContent).toContain("API ticket");
    expect(window.localStorage.getItem("zelio.repoFilter")).toBe("api");
  });

  it("renders no repo chip and no filter on a board with no added repos", async () => {
    fixture.repos = [];
    fixture.tickets = [ticket({ id: "T-1", title: "Home ticket" })];
    await mount("#/board");

    await vi.waitFor(() => expect(container.textContent).toContain("Home ticket"), {
      timeout: 15_000,
    });
    expect(container.querySelector("[data-repo-chip]")).toBeNull();
    expect(container.querySelector("#repo-filter")).toBeNull();
  });

  it("still asks a local board for its repo list", async () => {
    fixture.repos = [addedApi];
    await mount("#/board");

    await vi.waitFor(() => expect(filterOptions()).toContain("api"), { timeout: 15_000 });
    expect(repoReads()).toBeGreaterThan(0);
  });

  it("builds a phone's repo filter from its tickets and never asks for the repo list", async () => {
    window.sessionStorage.removeItem("zelio.token");
    fixture.remote = true;
    fixture.reposError = true;
    fixture.tickets = [
      ticket({ id: "T-1", title: "Home ticket" }),
      ticket({ id: "T-2", title: "Cloud ticket", repo: "zelio-cloud" }),
    ];
    await mount("#/board");

    await vi.waitFor(() => expect(filterOptions()).toEqual(["all", "Zelio", "zelio-cloud"]), {
      timeout: 15_000,
    });
    expect(container.textContent).not.toContain("Could not load repositories");

    fixture.tickets = [...fixture.tickets, ticket({ id: "T-3", title: "Later ticket" })];
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("Later ticket"), {
      timeout: 15_000,
    });
    expect(repoReads()).toBe(0);
    expect(container.textContent).not.toContain("Could not load repositories");
  });

  it("shows a phone only the tickets of the repo picked from its filter", async () => {
    window.sessionStorage.removeItem("zelio.token");
    fixture.remote = true;
    fixture.tickets = [
      ticket({ id: "T-1", title: "Home ticket" }),
      ticket({ id: "T-2", title: "Cloud ticket", repo: "zelio-cloud" }),
    ];
    await mount("#/board");

    await vi.waitFor(() => expect(container.textContent).toContain("Home ticket"), {
      timeout: 15_000,
    });
    const filter = container.querySelector<HTMLSelectElement>("#repo-filter")!;
    act(() => {
      filter.value = "zelio-cloud";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await vi.waitFor(() => expect(container.textContent).not.toContain("Home ticket"), {
      timeout: 15_000,
    });
    expect(container.textContent).toContain("Cloud ticket");
  });

  it.each([
    ["no tickets", []],
    ["only tickets with no repo", [ticket({ id: "T-1", title: "Home ticket" })]],
  ])("renders no repo filter and no banner on a phone with %s", async (_label, tickets) => {
    window.sessionStorage.removeItem("zelio.token");
    fixture.remote = true;
    fixture.reposError = true;
    fixture.tickets = tickets;
    await mount("#/board");

    await vi.waitFor(() => expect(container.textContent).toContain("Last updated"), {
      timeout: 15_000,
    });
    expect(container.querySelector("#repo-filter")).toBeNull();
    expect(container.textContent).not.toContain("Could not load repositories");
    expect(repoReads()).toBe(0);
  });
});
