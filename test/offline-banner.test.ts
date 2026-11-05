import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OfflineBanner } from "../src/web/components/offline-banner.js";

function render(props: {
  offline: boolean;
  liveDown?: boolean;
  lastSeen?: string | null;
  lastUpdated?: string | null;
  versionMismatch?: boolean;
}) {
  return renderToStaticMarkup(
    createElement(OfflineBanner, {
      offline: props.offline,
      liveDown: props.liveDown ?? false,
      lastSeen: props.lastSeen ?? null,
      lastUpdated: props.lastUpdated ?? null,
      versionMismatch: props.versionMismatch ?? false,
    }),
  );
}

describe("offline banner", () => {
  it("says how long the Mac has been gone and that writes are disabled", () => {
    const html = render({
      offline: true,
      lastSeen: "2026-01-01T10:15:00.000Z",
      lastUpdated: "2026-01-01T10:14:00.000Z",
    });

    expect(html).toContain("Mac offline since");
    expect(html).toContain("Showing last data");
    expect(html).toContain("Board writes are disabled");
    expect(html).toContain("Last updated");
  });

  it("degrades visibly when only the live socket is down", () => {
    const html = render({ offline: false, liveDown: true });
    expect(html).toContain("Live connection paused");
    expect(html).toContain("Polling the board every 30s");
  });

  it("calls out a Mac build that does not match the SPA", () => {
    const html = render({ offline: false, versionMismatch: true });
    expect(html).toContain("Update your Mac");
  });

  it("renders nothing when everything is healthy", () => {
    expect(render({ offline: false })).toBe("");
  });
});
