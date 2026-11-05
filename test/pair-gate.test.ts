import { describe, expect, it } from "vitest";

import { readPairTarget } from "../src/web/components/pair-gate.js";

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
