import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PairGate, readPairTarget } from "../src/web/components/pair-gate.js";

describe("pair link fragment", () => {
  it("reads a board id and code from the fragment", () => {
    expect(
      readPairTarget("#/pair?board=f9f4f4cd-9430-44fd-aa8a-e24a1949946d&code=one-time-code"),
    ).toEqual({
      boardId: "f9f4f4cd-9430-44fd-aa8a-e24a1949946d",
      code: "one-time-code",
    });
  });

  it("ignores an ordinary board hash", () => {
    expect(readPairTarget("#/board")).toBeNull();
    expect(readPairTarget("")).toBeNull();
    expect(readPairTarget("#/pair?board=only-a-board")).toBeNull();
  });
});

describe("pair gate copy", () => {
  it("invites a phone that has never paired", () => {
    const html = renderToStaticMarkup(createElement(PairGate, { expired: false }));
    expect(html).toContain("Pair this phone");
    expect(html).toContain("choose Pair phone");
  });

  it("tells a revoked phone to scan a fresh code", () => {
    const html = renderToStaticMarkup(createElement(PairGate, { expired: true }));
    expect(html).toContain("This phone was unpaired");
    expect(html).toContain("revoked this device");
  });
});
