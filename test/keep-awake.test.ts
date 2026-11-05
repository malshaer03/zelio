import { describe, expect, it } from "vitest";

import { caffeinateArgs, createKeepAwake, startCaffeinate } from "../src/run/keep-awake.js";

/** Records every assertion the guard asks for, without touching the real machine. */
function assertions() {
  const started: number[] = [];
  const killed: number[] = [];
  let made = 0;

  return {
    start: () => {
      const id = ++made;
      started.push(id);
      return { kill: () => void killed.push(id) };
    },
    started: () => started,
    killed: () => killed,
  };
}

describe("what caffeinate is asked for", () => {
  it("keeps the system and the disk up, and lets the display sleep", () => {
    expect(caffeinateArgs(1234)).toEqual(["-i", "-m", "-w", "1234"]);
  });

  it("ties its lifetime to the board, so a crash cannot leave the Mac awake", () => {
    // -w is the board's pid: if zelio is killed outright, caffeinate notices and
    // exits instead of holding the machine up until someone finds it.
    expect(caffeinateArgs(1234).at(-1)).toBe("1234");
  });
});

describe("the keep-awake guard", () => {
  it("holds a single assertion however many times a run is reported", () => {
    const real = assertions();
    const guard = createKeepAwake(real.start);

    guard.hold();
    guard.hold();
    guard.hold();

    expect(real.started()).toHaveLength(1);
    expect(guard.holding()).toBe(true);
  });

  it("drops the assertion when the last run ends", () => {
    const real = assertions();
    const guard = createKeepAwake(real.start);

    guard.hold();
    guard.release();

    expect(real.killed()).toEqual(real.started());
    expect(guard.holding()).toBe(false);
  });

  it("starts a new assertion for the next run", () => {
    const real = assertions();
    const guard = createKeepAwake(real.start);

    guard.hold();
    guard.release();
    guard.hold();

    expect(real.started()).toHaveLength(2);
    expect(guard.holding()).toBe(true);
  });

  it("does nothing when released with nothing held", () => {
    const real = assertions();
    const guard = createKeepAwake(real.start);

    guard.release();

    expect(real.started()).toHaveLength(0);
    expect(real.killed()).toHaveLength(0);
    expect(guard.holding()).toBe(false);
  });

  it("never holds again once the board is shutting down", () => {
    const real = assertions();
    const guard = createKeepAwake(real.start);

    guard.hold();
    guard.stop();
    guard.hold();

    expect(real.killed()).toEqual(real.started());
    expect(real.started()).toHaveLength(1);
    expect(guard.holding()).toBe(false);
  });

  it("is quiet on a machine that cannot hold an assertion", () => {
    const guard = createKeepAwake(() => null);

    expect(() => guard.hold()).not.toThrow();
    expect(guard.holding()).toBe(false);
    expect(guard.release).not.toThrow();
  });

  it("survives a caffeinate that will not start, and tries again later", () => {
    let attempts = 0;
    const guard = createKeepAwake(() => {
      attempts++;
      throw new Error("spawn caffeinate ENOENT");
    });

    expect(() => guard.hold()).not.toThrow();
    expect(guard.holding()).toBe(false);
    expect(() => guard.hold()).not.toThrow();
    expect(attempts).toBe(2);
  });
});

describe("the default assertion", () => {
  it("only exists on macOS", () => {
    // The guard is a convenience, not a correctness rule: on any other platform
    // it reports that it holds nothing rather than pretending.
    if (process.platform === "darwin") return;
    expect(startCaffeinate()).toBeNull();
  });
});
