import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Markdown } from "../src/web/components/markdown.js";

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe("ticket markdown", () => {
  it("renders headings, emphasis, lists, links, code, and GFM checklists", () => {
    const html = render(
      "## Scope\n\n**Bold** and *italic* with `code`.\n\n- First\n- Second\n\n1. Ordered\n\n- [x] Done\n- [ ] Pending\n\n[Docs](https://example.com)\n\n```ts\nconst ready = true;\n```",
    );
    for (const expected of [
      "<h2>Scope</h2>",
      "<strong>Bold</strong>",
      "<em>italic</em>",
      "<code>code</code>",
      "<ul>",
      "<ol>",
      'aria-label="Checked"',
      'aria-label="Unchecked"',
      'href="https://example.com"',
      "<pre>",
    ])
      expect(html).toContain(expected);
  });

  it("does not execute embedded HTML or unsafe URLs, or load remote images", () => {
    const html = render(
      "<script>alert(1)</script>\n\n[Bad](javascript:alert)\n\n![Diagram](https://tracker.example/pixel.png)",
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
    expect(html).toContain("Diagram");
  });
});
