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
  repos: Array<{ name: string; root: string; added_at: string }>;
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
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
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
            return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
          case "/api/repos":
            return json({ home: { name: "zelio", root: "/work/zelio" }, repos: fixture.repos });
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
            return json({ name: "zelio", indexing: false, index: null });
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
                model: "",
                plannerModel: "x",
                developerModel: "x",
                effectiveHarness: "pi",
                effectiveDeveloperModel: "x",
                modelChosen: true,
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

  const typeInto = (field: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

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
});
