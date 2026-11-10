import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PiRpcRuntime } from "../src/run/pi-rpc.js";

const fixture = join(process.cwd(), "test/fixtures/steer-harness.mjs");

function runtime(mode = "accept", messageTimeoutMs = 100): PiRpcRuntime {
  return new PiRpcRuntime({
    command: fixture,
    timeoutMs: 2_000,
    messageTimeoutMs,
  });
}

async function untilSettled(run: ReturnType<PiRpcRuntime["spawn"]>): Promise<void> {
  for await (const event of run.events) {
    if (event.type === "settled") return;
  }
}

describe("Pi RPC steering", () => {
  it("returns true only after pi acknowledges a steer in the active process", async () => {
    const run = runtime().spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "accept" },
    });
    const iterator = run.events[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toEqual({ type: "text", text: "ready" });
    const accepted = await run.sendMessage?.("please focus on the parser");
    expect(accepted).toBe(true);
    run.abort();
  });

  it("returns false for a rejected or unacknowledged steer", async () => {
    const rejected = runtime("reject").spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "reject" },
    });
    expect(await rejected.sendMessage?.("change direction")).toBe(false);
    rejected.abort();

    const timedOut = runtime("timeout", 20).spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "timeout" },
    });
    expect(await timedOut.sendMessage?.("change direction")).toBe(false);
    timedOut.abort();
  });

  it("returns false after the turn settles or the process ends", async () => {
    const settled = runtime("settled").spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "settled" },
    });
    await untilSettled(settled);
    expect(await settled.sendMessage?.("too late")).toBe(false);

    const ending = runtime("exit").spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "exit" },
    });
    expect(await ending.sendMessage?.("process is ending")).toBe(false);
  });

  it("settles an outstanding steer as false when aborted", async () => {
    const run = runtime("timeout", 1_000).spawn(process.cwd(), "start", {
      env: { PI_STEER_FIXTURE_MODE: "timeout" },
    });
    const pending = run.sendMessage?.("follow up");
    run.abort();
    expect(await pending).toBe(false);
  });
});
