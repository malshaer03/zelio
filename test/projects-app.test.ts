// @vitest-environment happy-dom
import { act } from "react";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/web/App.js";

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Projects navigation through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  let saved: { id: string; name: string; repositories: { name: string; root: string }[] }[];

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    saved = [];
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        if (path === "/api/projects/P-1/board") {
          return json({
            project: { id: "P-1", name: "Website" },
            repositories: [
              {
                name: "app",
                root: "/repos/app",
                running: true,
                error: null,
                tickets: [{ id: "T-1", title: "App ticket", state: "todo" }],
              },
              {
                name: "api",
                root: "/repos/api",
                running: true,
                error: null,
                tickets: [{ id: "T-1", title: "API ticket", state: "review" }],
              },
            ],
          });
        }
        if (path === "/api/projects") {
          if (init?.method === "POST") {
            const body = JSON.parse(String(init.body)) as { name: string; repositories: string[] };
            const project = {
              id: "P-1",
              name: body.name,
              repositories: body.repositories.map((rootPath) => ({
                name: rootPath.split("/").at(-1)!,
                root: rootPath,
              })),
            };
            saved = [project];
            return json({ project }, 201);
          }
          return json({ projects: saved });
        }
        if (path === "/api/me")
          return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
        if (path === "/api/snapshot")
          return json({
            rev: 1,
            tickets: [],
            runs: {},
            costs: {},
            turnStatus: null,
            runStatuses: [],
            serverTime: new Date().toISOString(),
          });
        if (path === "/api/profiles") return json({ profiles: [] });
        if (path === "/api/orchestrator")
          return json({ conversation: { messages: [], plan: null } });
        if (path === "/api/workflows") return json({ workflows: {} });
        if (path === "/api/settings")
          return json({ settings: { maxAgents: 2, plannerThinking: "high" } });
        if (path === "/api/repo")
          return json({ name: "current-repo", indexing: false, index: null });
        return json({});
      }),
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("opens Projects from navigation and creates a named project with two folders", async () => {
    await act(async () => root.render(createElement(App)));
    await act(async () =>
      (container.querySelector('[aria-label="Projects"]') as HTMLButtonElement).click(),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("No projects yet"), {
      timeout: 15_000,
    });
    await act(async () =>
      (
        Array.from(container.querySelectorAll("button")).find((button) =>
          button.textContent?.includes("New"),
        ) as HTMLButtonElement
      ).click(),
    );
    const inputs = container.querySelectorAll("[role=dialog] input");
    await act(async () => {
      const setInput = (input: Element, value: string) => {
        const field = input as HTMLInputElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
      };
      setInput(inputs[0]!, "Website");
      setInput(inputs[1]!, "/repos/app");
      setInput(inputs[2]!, "/repos/api");
    });
    await act(async () =>
      (
        Array.from(container.querySelectorAll("button")).find(
          (button) => button.textContent === "Create project",
        ) as HTMLButtonElement
      ).click(),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Website"), { timeout: 15_000 });
    expect(saved[0]!.repositories.map((item) => item.root)).toEqual(["/repos/app", "/repos/api"]);
    await act(async () =>
      (
        Array.from(container.querySelectorAll("button")).find(
          (button) => button.textContent === "Website",
        ) as HTMLButtonElement
      ).click(),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("API ticket"), {
      timeout: 15_000,
    });
    expect(container.textContent).toContain("app · T-1");
    expect(container.textContent).toContain("api · T-1");
  });
});
