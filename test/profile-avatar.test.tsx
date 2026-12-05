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

interface Account {
  id: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
}

const PERSON: Account = {
  id: "user-1",
  name: "Test Person",
  email: "person@example.test",
  avatarUrl: AVATAR,
};

/**
 * Only `/api/*` is stubbed. The signed-in account comes back from /api/account;
 * `current` is read per request, so a test can sign someone else in mid-run.
 */
function stubApi(current: () => Account | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), window.location.href).pathname;
      if (init?.method === "POST") return json({});
      switch (path) {
        case "/api/me":
          return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
        case "/api/account":
          return json({ account: current() });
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
              effectiveHarness: "pi",
              completedAt: null,
            },
          });
        default:
          return json({});
      }
    }),
  );
}

describe("the signed-in account, through App", () => {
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
    stubApi(() => PERSON);
    await openPage("#/board");

    await vi.waitFor(() => expect(profileButton()!.querySelector("img")?.src).toBe(AVATAR));
    // The connection dot is still in the circle, whichever state it reports.
    expect(profileButton()!.querySelector("span[title]")?.getAttribute("title")).toMatch(
      /^(Board is live|Reconnecting to the board)$/,
    );
  });

  it("shows the same picture in the Profile page's large tile", async () => {
    stubApi(() => PERSON);
    await openPage("#/profile");

    await vi.waitFor(() => expect(pageTile()?.tagName).toBe("IMG"));
    expect((pageTile() as HTMLImageElement).src).toBe(AVATAR);
    expect(pictures()).toHaveLength(2);
  });

  it("shows Z in both places, and no broken image, once the picture fails to load", async () => {
    stubApi(() => PERSON);
    await openPage("#/profile");
    await vi.waitFor(() => expect(pictures()).toHaveLength(2));

    act(() => pictures().forEach((img) => img.dispatchEvent(new Event("error"))));

    expect(pictures()).toHaveLength(0);
    expect(profileButton()!.firstElementChild?.textContent).toBe("Z");
    expect(pageTile()?.tagName).toBe("SPAN");
    expect(pageTile()?.textContent).toBe("Z");
  });

  it("shows Z in both places when the account has no picture", async () => {
    stubApi(() => ({ ...PERSON, avatarUrl: null }));
    await openPage("#/profile");

    await vi.waitFor(() => expect(pageTile()?.textContent).toBe("Z"));
    expect(profileButton()!.firstElementChild?.textContent).toBe("Z");
    expect(profileButton()!.querySelector("img")).toBeNull();
    expect(pictures()).toHaveLength(0);
  });

  const pageText = () => document.querySelector("[data-profile-account]")?.textContent ?? "";
  const fieldValue = (label: string) =>
    [...document.querySelectorAll("label")]
      .find((el) => el.textContent?.startsWith(label))
      ?.querySelector("input")?.value;

  it("shows the signed-in account's name and email, not placeholder values", async () => {
    stubApi(() => PERSON);
    await openPage("#/profile");

    await vi.waitFor(() => expect(pageText()).toContain("Test Person"), { timeout: 15_000 });
    expect(pageText()).toContain("person@example.test");
    expect(fieldValue("Name")).toBe("Test Person");
    expect(fieldValue("Email")).toBe("person@example.test");
    expect(document.body.textContent).not.toContain("Main Board");
    expect(document.body.textContent).not.toContain("Local board owner");
  });

  it("follows a new login when the tab comes back, and a logout after it", async () => {
    let current: Account | null = PERSON;
    stubApi(() => current);
    await openPage("#/profile");
    await vi.waitFor(() => expect(pageText()).toContain("Test Person"), { timeout: 15_000 });

    current = { id: "user-2", name: "Other Person", email: "other@example.test", avatarUrl: null };
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await vi.waitFor(() => expect(pageText()).toContain("Other Person"), { timeout: 15_000 });
    expect(pageText()).not.toContain("Test Person");
    expect(pageTile()?.textContent).toBe("Z");

    // A logout leaves no Profile to show: the page goes back to the board.
    current = null;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await vi.waitFor(() => expect(window.location.hash).toBe("#/board"), { timeout: 15_000 });
    expect(document.querySelector("[data-profile-account]")).toBeNull();
    expect(document.body.textContent).not.toContain("other@example.test");
  });

  it("asks for a fresh sign-in when the login shared no name, email or picture", async () => {
    stubApi(() => ({ id: "user-1", name: null, email: null, avatarUrl: null }));
    await openPage("#/profile");

    await vi.waitFor(() => expect(pageText()).toContain("did not share a name, email or picture"), {
      timeout: 15_000,
    });
    expect(pageText()).toContain("Zelio Cloud account");
  });

  describe("signed out", () => {
    /** The board needs no account, so a signed-out board has no Profile anywhere. */
    async function openSignedOut(hash: "#/board" | "#/profile" | "#/more") {
      stubApi(() => null);
      window.location.hash = hash;
      await act(async () => {
        root.render(createElement(App));
      });
      await vi.waitFor(() => expect(document.querySelector("[data-board-status]")).toBeTruthy(), {
        timeout: 15_000,
      });
    }

    const profileLinks = () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
        (button) =>
          button.getAttribute("aria-label") === "Profile" ||
          button.textContent?.trim() === "Profile",
      );

    it("shows no Profile in the rail, only the connection dot", async () => {
      await openSignedOut("#/board");
      expect(profileLinks()).toHaveLength(0);
      expect(document.querySelector("[data-board-status]")?.getAttribute("title")).toMatch(
        /^(Board is live|Reconnecting to the board)$/,
      );
      // The rest of the rail is still there.
      expect(document.querySelector('button[aria-label="Pair phone"]')).toBeTruthy();
    });

    it("sends a saved Profile link back to the board", async () => {
      await openSignedOut("#/profile");
      await vi.waitFor(() => expect(window.location.hash).toBe("#/board"), { timeout: 15_000 });
      expect(document.querySelector("[data-profile-account]")).toBeNull();
    });

    it("leaves Profile out of the phone-sized More list", async () => {
      await openSignedOut("#/more");
      await vi.waitFor(() => expect(document.querySelector('[aria-label="More"]')).toBeTruthy(), {
        timeout: 15_000,
      });
      expect(document.querySelector('[aria-label="More"]')?.textContent).toContain("Settings");
      expect(profileLinks()).toHaveLength(0);
    });
  });
});
