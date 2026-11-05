import { afterEach, describe, expect, it, vi } from "vitest";

import { isCoarsePointer } from "../src/web/lib/pointer.js";

const withPointer = (query: { coarse?: boolean; fine?: boolean }) =>
  vi.stubGlobal("window", {
    matchMedia: (media: string) => ({
      matches: media === "(pointer: coarse)" ? query.coarse === true : query.fine === true,
    }),
  });

describe("isCoarsePointer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is true on a phone's touch pointer", () => {
    withPointer({ coarse: true });
    expect(isCoarsePointer()).toBe(true);
  });

  it("is false for a mouse", () => {
    withPointer({ fine: true });
    expect(isCoarsePointer()).toBe(false);
  });

  it("is false without a window, or without matchMedia", () => {
    expect(isCoarsePointer()).toBe(false);
    vi.stubGlobal("window", {});
    expect(isCoarsePointer()).toBe(false);
  });
});
