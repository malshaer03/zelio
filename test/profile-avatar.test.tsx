// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

const AVATAR = "https://avatars.example/zelio.png";
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

/** Only `/api/*` is stubbed. The account's picture comes back from /api/me. */
function stubApi(avatarUrl: string | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), window.location.href).pathname;
      if (init?.method === "POST") return json({});
      switch (path) {
        case "/api/me":
          return json({ principal: { kind: "local" }, capabilities: [], build: "test", avatarUrl });
        case "/api/snapshot":
          return json({
            rev: 1,
            tickets: [],
            runs: {},
            costs: {},
            turnStatus: null,
            runStatuses: [],
            serverTime: new Date().toISOString(),
          });
        case "/api/profiles":
          return json({ profiles: [] });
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
}

describe("the account picture, through App", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Opens the board or the Profile page the way the hash router does. */
  async function openPage(hash: "#/board" | "#/profile") {
    window.location.hash = hash;
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(profileButton()).toBeTruthy(), { timeout: 15_000 });
  }

  // The rail also has a "Profile" nav item; the account circle is the round one.
  const profileButton = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Profile"].rounded-full');
  const pageTile = () =>
    [...document.querySelectorAll<HTMLElement>("span, img")].find((el) =>
      el.className.includes("size-14"),
    );
  const pictures = () => [...document.querySelectorAll<HTMLImageElement>(`img[src="${AVATAR}"]`)];

  it("shows the picture in the sidebar circle and keeps the connection dot", async () => {
    stubApi(AVATAR);
    await openPage("#/board");

    await vi.waitFor(() => expect(profileButton()!.querySelector("img")?.src).toBe(AVATAR));
    // The connection dot is still in the circle, whichever state it reports.
    expect(profileButton()!.querySelector("span[title]")?.getAttribute("title")).toMatch(
      /^(Board is live|Reconnecting to the board)$/,
    );
  });

  it("shows the same picture in the Profile page's large tile", async () => {
    stubApi(AVATAR);
    await openPage("#/profile");

    await vi.waitFor(() => expect(pageTile()?.tagName).toBe("IMG"));
    expect((pageTile() as HTMLImageElement).src).toBe(AVATAR);
    expect(pictures()).toHaveLength(2);
  });

  it("shows Z in both places, and no broken image, once the picture fails to load", async () => {
    stubApi(AVATAR);
    await openPage("#/profile");
    await vi.waitFor(() => expect(pictures()).toHaveLength(2));

    act(() => pictures().forEach((img) => img.dispatchEvent(new Event("error"))));

    expect(pictures()).toHaveLength(0);
    expect(profileButton()!.firstElementChild?.textContent).toBe("Z");
    expect(pageTile()?.tagName).toBe("SPAN");
    expect(pageTile()?.textContent).toBe("Z");
  });

  it("shows Z in both places when the account has no picture", async () => {
    stubApi(null);
    await openPage("#/profile");

    await vi.waitFor(() => expect(pageTile()?.textContent).toBe("Z"));
    expect(profileButton()!.firstElementChild?.textContent).toBe("Z");
    expect(profileButton()!.querySelector("img")).toBeNull();
    expect(pictures()).toHaveLength(0);
  });
});
