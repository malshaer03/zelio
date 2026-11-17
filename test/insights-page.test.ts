// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InsightsPage } from "../src/web/components/pages.js";
import type { createApi } from "../src/web/lib/api.js";

type Api = ReturnType<typeof createApi>;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Mounts the page and lets its metrics effect settle. */
async function mount(metrics: () => Promise<unknown>) {
  const api = { metrics: vi.fn(metrics) } as unknown as Api;
  await act(async () => {
    root.render(createElement(InsightsPage, { api }));
  });
  await act(async () => {
    await Promise.resolve();
  });
  return container;
}

describe("InsightsPage tiles", () => {
  it("hides the Planner p50 tile and keeps Planner p90, Runs and Spend", async () => {
    const page = await mount(async () => ({ cost: 1.5 }));

    expect(page.querySelector('[data-insight-tile="planner-p50"]')).toBeNull();
    expect(page.textContent).not.toContain("Planner p50");
    expect(page.textContent).not.toContain("Median turn");

    expect(page.querySelector('[data-insight-tile="planner-p90"]')).not.toBeNull();
    expect(page.querySelector('[data-insight-tile="runs"]')).not.toBeNull();
    expect(page.querySelector('[data-insight-tile="spend"]')).not.toBeNull();
  });

  it("shows the formatted spend returned by the metrics call", async () => {
    const page = await mount(async () => ({ cost: 1.5 }));
    const spend = page.querySelector('[data-insight-tile="spend"]');
    expect(spend?.textContent).toBe("$1.50");
  });

  it("shows the error below the tiles and keeps '—' for Spend when metrics fails", async () => {
    const page = await mount(async () => {
      throw new Error("board unreachable");
    });
    const spend = page.querySelector('[data-insight-tile="spend"]');
    expect(spend?.textContent).toBe("—");
    expect(page.querySelector('[data-insight-tile="planner-p90"]')).not.toBeNull();
    const error = page.querySelector("[data-insights-error]");
    expect(error?.textContent).toBe("board unreachable");
  });
});
