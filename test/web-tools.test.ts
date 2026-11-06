import { describe, expect, it } from "vitest";

import {
  formatHits,
  htmlToText,
  parseGithubHtml,
  parseWikipediaSearch,
  tools,
} from "../src/orchestrator/web.js";

describe("turning a page into text", () => {
  it("drops scripts, styles and head, and keeps the reading", () => {
    const html = `<!doctype html><html><head><title>t</title><style>.a{}</style></head>
      <body><script>alert(1)</script><h1>Dark mode</h1><p>One&nbsp;paragraph &amp; a half.</p>
      <ul><li>first</li><li>second</li></ul></body></html>`;

    const text = htmlToText(html);
    expect(text).toContain("Dark mode");
    expect(text).toContain("One paragraph & a half.");
    expect(text).toContain("first");
    expect(text).not.toContain("alert(1)");
    expect(text).not.toContain(".a{}");
  });
});

describe("search results", () => {
  it("reads repositories out of GitHub's search page", () => {
    const hits = parseGithubHtml(
      `<a href="/deepseek-ai/DeepSeek-V3">x</a>
       <a href="/deepseek-ai/DeepSeek-V3">again</a>
       <a href="/login">login</a>
       <a href="/search?q=x">more</a>`,
    );

    expect(hits).toHaveLength(1);
    expect(hits[0]!.source).toBe("github");
    expect(hits[0]!.url).toBe("https://github.com/deepseek-ai/DeepSeek-V3");
  });

  it("reads Wikipedia pages", () => {
    const hits = parseWikipediaSearch(
      JSON.stringify({
        pages: [{ key: "Dark_mode", title: "Dark mode", description: "Colour scheme" }],
      }),
    );

    expect(hits[0]!.url).toBe("https://en.wikipedia.org/wiki/Dark_mode");
    expect(hits[0]!.note).toBe("Colour scheme");
  });

  it("renders one line per hit, with the source", () => {
    const rendered = formatHits(
      [{ source: "github", title: "a/b", url: "https://github.com/a/b", note: "" }],
      5,
    );
    expect(rendered).toBe("- [github] a/b — https://github.com/a/b");
  });
});

describe("the tools the planner gets", () => {
  it("can read the web and the repo, and nothing else", () => {
    expect(tools.map((tool) => tool.name)).toEqual(["web_fetch", "web_search", "explore"]);
    const required: Record<string, string[]> = {
      web_fetch: ["url"],
      web_search: ["query"],
      explore: ["question"],
    };
    for (const tool of tools) {
      expect((tool.parameters as { required: string[] }).required).toEqual(required[tool.name]);
    }
  });

  it("refuses a scout question that is empty, instead of spending a process on it", async () => {
    const explore = tools.find((tool) => tool.name === "explore")!;
    await expect(explore.execute("t", { question: "  " })).rejects.toThrow(/question/);
  });

  it("refuses a private address, so the planner cannot read the local board", async () => {
    const fetchTool = tools.find((tool) => tool.name === "web_fetch")!;
    await expect(
      fetchTool.execute("t", { url: "http://127.0.0.1:7410/api/tickets" }),
    ).rejects.toThrow(/private address/);
  });

  it("refuses anything that is not http(s)", async () => {
    const fetchTool = tools.find((tool) => tool.name === "web_fetch")!;
    await expect(fetchTool.execute("t", { url: "file:///etc/passwd" })).rejects.toThrow(
      /http and https/,
    );
  });
});
