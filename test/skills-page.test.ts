// @vitest-environment happy-dom
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";
import { MobileMore } from "../src/web/components/mobile-pages.js";
import { Sidebar } from "../src/web/components/sidebar.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const FRONTEND = "# Frontend\nKeep the layout plain.";
const BLOB_LINK = "https://github.com/acme/skills/blob/main/frontend/SKILL.md";

interface SkillRow {
  name: string;
  text: string;
  source: string;
  enabled: boolean;
}

/**
 * Only `/api/*` is stubbed. The stub keeps the skill list the way the server
 * would, so a reload of the page shows what was saved.
 */
function stubApi(initial: SkillRow[] = []) {
  const skills = [...initial];
  const writes: Array<{ path: string; method: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), window.location.href).pathname;
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (method !== "GET") writes.push({ path, method, body });

      if (path === "/api/skills" && method === "GET") return json({ skills });
      if (path === "/api/skills" && method === "POST") {
        const saved = {
          ...(body as Omit<SkillRow, "enabled">),
          enabled: true,
          source: body.source ?? "",
        };
        skills.push(saved as SkillRow);
        return json({ skill: saved }, 201);
      }
      if (path === "/api/skills/import") {
        if (String(body.url).includes("missing")) {
          return json({ error: "GitHub has no file at that link" }, 404);
        }
        return json({ skill: { name: "frontend", text: FRONTEND, source: BLOB_LINK } });
      }
      if (path.startsWith("/api/skills/") && method === "PUT") {
        const name = decodeURIComponent(path.slice("/api/skills/".length));
        const skill = skills.find((row) => row.name === name);
        if (!skill) return json({ error: "no such skill" }, 404);
        Object.assign(skill, body);
        return json({ skill });
      }
      switch (path) {
        case "/api/me":
          return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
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
  return { skills, writes };
}

/** Sets a controlled input's value the way a person's typing does, so React sees it. */
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  act(() => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function fieldLabelled(label: string): HTMLInputElement | HTMLTextAreaElement {
  const found = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label="${label}"]`,
  );
  if (!found) throw new Error(`no field labelled ${label}`);
  return found;
}

function inputWithPlaceholder(fragment: string): HTMLInputElement {
  const found = [...document.querySelectorAll<HTMLInputElement>("input")].find((input) =>
    input.placeholder.includes(fragment),
  );
  if (!found) throw new Error(`no input with placeholder ${fragment}`);
  return found;
}

function buttonNamed(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!found) throw new Error(`no button named ${text}`);
  return found;
}

/** The Skills page through App, reached the way a person reaches it: the rail or the hash. */
describe("the Skills page, through App", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/skills";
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

  const mount = async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("Reusable agent guidance"), {
      timeout: 15_000,
    });
  };

  it("lists a saved skill and persists a switch-off across a reload", async () => {
    const api = stubApi([{ name: "caveman", text: "Talk short.", source: "", enabled: true }]);
    await mount();

    const toggle = await vi.waitFor(
      () => {
        const found = document.querySelector<HTMLButtonElement>(
          '[role="switch"][aria-label="caveman enabled"]',
        );
        expect(found).toBeTruthy();
        return found!;
      },
      { timeout: 15_000 },
    );
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    act(() => toggle.click());

    await vi.waitFor(() =>
      expect(
        document
          .querySelector('[role="switch"][aria-label="caveman enabled"]')
          ?.getAttribute("aria-checked"),
      ).toBe("false"),
    );
    expect(api.writes).toEqual([
      { path: "/api/skills/caveman", method: "PUT", body: { enabled: false } },
    ]);
    expect(api.skills[0]?.enabled).toBe(false);

    // A reload is a fresh mount: the switch comes back from the server, still off.
    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    await vi.waitFor(() =>
      expect(
        document
          .querySelector('[role="switch"][aria-label="caveman enabled"]')
          ?.getAttribute("aria-checked"),
      ).toBe("false"),
    );
  });

  it("adds a typed skill and lists it", async () => {
    const api = stubApi();
    await mount();

    type(fieldLabelled("Skill name"), "ponytail");
    type(fieldLabelled("Skill text"), "Name things plainly.");
    act(() => buttonNamed("Add skill").click());

    const card = await vi.waitFor(
      () => {
        const found = document.querySelector<HTMLTextAreaElement>('[aria-label="ponytail text"]');
        expect(found).toBeTruthy();
        return found!;
      },
      { timeout: 15_000 },
    );
    expect(card.value).toBe("Name things plainly.");
    expect(api.writes).toEqual([
      {
        path: "/api/skills",
        method: "POST",
        body: { name: "ponytail", text: "Name things plainly.", source: "" },
      },
    ]);
  });

  it("refuses an empty name or empty text with a visible message and saves nothing", async () => {
    const api = stubApi();
    await mount();

    act(() => buttonNamed("Add skill").click());
    expect(container.textContent).toContain("Give the skill a name before adding it.");

    type(fieldLabelled("Skill name"), "frontend");
    act(() => buttonNamed("Add skill").click());
    expect(container.textContent).toContain("The skill needs some text before it can be added.");

    expect(api.writes).toEqual([]);
  });

  it("loads a GitHub file into the form and creates the skill only when confirmed", async () => {
    const api = stubApi();
    await mount();

    type(inputWithPlaceholder("github.com"), BLOB_LINK);
    act(() => buttonNamed("Load from link").click());

    await vi.waitFor(() => expect(fieldLabelled("Skill text").value).toBe(FRONTEND));
    expect(fieldLabelled("Skill name").value).toBe("frontend");
    expect(api.writes).toEqual([
      { path: "/api/skills/import", method: "POST", body: { url: BLOB_LINK } },
    ]);

    act(() => buttonNamed("Add skill").click());
    await vi.waitFor(
      () => expect(document.querySelector('[aria-label="frontend text"]')).toBeTruthy(),
      { timeout: 15_000 },
    );
    expect(api.writes.at(-1)).toEqual({
      path: "/api/skills",
      method: "POST",
      body: { name: "frontend", text: FRONTEND, source: BLOB_LINK },
    });
    expect(api.skills).toEqual([
      { name: "frontend", text: FRONTEND, source: BLOB_LINK, enabled: true },
    ]);
  });

  it("shows the error from a link that GitHub cannot answer for, and creates nothing", async () => {
    const api = stubApi();
    await mount();

    type(
      inputWithPlaceholder("github.com"),
      "https://github.com/acme/skills/blob/main/missing/SKILL.md",
    );
    act(() => buttonNamed("Load from link").click());

    await vi.waitFor(() =>
      expect(container.textContent).toContain("GitHub has no file at that link"),
    );
    expect(fieldLabelled("Skill name").value).toBe("");
    expect(api.skills).toEqual([]);
    expect(api.writes.some((write) => write.path === "/api/skills")).toBe(false);
  });

  it("edits a skill's text and saves it", async () => {
    const api = stubApi([{ name: "caveman", text: "Talk short.", source: "", enabled: true }]);
    await mount();

    const field = await vi.waitFor(
      () => {
        const found = document.querySelector<HTMLTextAreaElement>('[aria-label="caveman text"]');
        expect(found).toBeTruthy();
        return found!;
      },
      { timeout: 15_000 },
    );
    type(field, "Talk short, then stop.");
    act(() => buttonNamed("Save text").click());

    await vi.waitFor(() => expect(api.skills[0]?.text).toBe("Talk short, then stop."));
    expect(api.writes).toEqual([
      { path: "/api/skills/caveman", method: "PUT", body: { text: "Talk short, then stop." } },
    ]);
  });
});

describe("the Skills nav entry", () => {
  it("is absent from the desktop sidebar while the other rail items stay", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        page: "board",
        onNavigate: () => undefined,
        connected: true,
      }),
    );
    expect(html).not.toContain('aria-label="Skills"');
    for (const label of [
      "Board",
      "Repos",
      "Workflows",
      "Insights",
      "Providers",
      "Profile",
      "Settings",
    ]) {
      expect(html).toContain(`aria-label="${label}"`);
    }
  });

  it("is absent from the phone's More list while its other rows stay", () => {
    const html = renderToStaticMarkup(createElement(MobileMore, { onNavigate: () => undefined }));
    expect(html).not.toContain("Skills");
    expect(html).toContain("Repos");
    expect(html).toContain("Settings");
  });
});
