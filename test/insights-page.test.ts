import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { InsightsPage } from "../src/web/components/pages.js";
import type { createApi } from "../src/web/lib/api.js";

/**
 * A static render never runs effects, so the page is asserted in its first
 * paint: both tiles present and empty. The stub only has the two reads it
 * schedules, and neither is awaited here.
 */
const api = {
  latestRuns: async () => ({}),
  metrics: async () => ({ tokens: { input: 0, output: 0, total: 0 } }),
} as unknown as ReturnType<typeof createApi>;

describe("the insights tiles", () => {
  it("shows a run count and a token total, with no planner measurement", () => {
    const html = renderToStaticMarkup(createElement(InsightsPage, { api }));
    const tiles = [...html.matchAll(/data-insight-tile="([^"]+)"/g)].map((match) => match[1]);

    expect(tiles).toEqual(["runs", "tokens"]);
    expect(html).not.toContain('data-insight-tile="planner-p50"');
    expect(html).not.toContain('data-insight-tile="planner-p90"');
    expect(html).not.toContain("Planner p50");
    expect(html).not.toContain("Planner p90");
    expect(html).not.toMatch(/planner/i);
    expect(html).not.toMatch(/retr(y|ies)/i);
  });
});
