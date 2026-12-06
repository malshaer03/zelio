import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OpencodePlannerSession } from "../src/orchestrator/opencode-session.js";
import type { PlannerRequest } from "../src/orchestrator/session.js";
import type { AgentEvent } from "../src/run/types.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-opencode.mjs", import.meta.url));
const WAIT = { timeout: 15_000 };

const dirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Call {
  argv: string[];
  config: string | null;
}

function setup(mode?: string, request: Partial<PlannerRequest> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "opencode-planner-"));
  dirs.push(dir);
  const capture = join(dir, "capture.jsonl");
  vi.stubEnv("OPENCODE_FIXTURE_CAPTURE", capture);
  if (mode) vi.stubEnv("OPENCODE_FIXTURE_MODE", mode);
  const session = new OpencodePlannerSession({
    command: FAKE,
    cwd: dir,
    systemPrompt: "You plan.",
    prompt: "plan digests",
    id: "turn-1",
    model: "a/b",
    timeoutMs: 30_000,
    ...request,
  });
  const events: AgentEvent[] = [];
  const done = (async () => {
    for await (const event of session.events) events.push(event);
  })();
  const calls = (): Call[] =>
    existsSync(capture)
      ? readFileSync(capture, "utf8")
          .split("\n")
          .filter((line) => line.trim() !== "")
          .map((line) => JSON.parse(line) as Call)
      : [];
  const settles = () => events.filter((event) => event.type === "settled").length;
  return { session, events, done, calls, settles };
}

const valueAfter = (argv: readonly string[], flag: string): string | undefined => {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
};

describe("OpenCode planner session", () => {
  it("plans read-only on one archived session across turns, then closes", async () => {
    const { session, events, done, calls, settles } = setup();
    await vi.waitFor(() => expect(settles()).toBe(1), WAIT);
    expect(events).toContainEqual({ type: "text", text: "done" });

    session.prompt("now the cards");
    await vi.waitFor(() => expect(settles()).toBe(2), WAIT);
    session.close();
    await done;
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });

    const [first, second] = calls();
    expect(first!.argv).toContain("--archived");
    expect(valueAfter(first!.argv, "--agent")).toBe("zelio");
    expect(valueAfter(first!.argv, "--model")).toBe("a/b");
    expect(valueAfter(first!.argv, "--session")).toMatch(/^ses_/);
    expect(valueAfter(second!.argv, "--session")).toBe(valueAfter(first!.argv, "--session"));
    expect(first!.argv.at(-1)).toBe("plan digests");
    expect(second!.argv.at(-1)).toBe("now the cards");
    expect(JSON.parse(first!.config!).agent.zelio).toMatchObject({
      prompt: "You plan.",
      permission: { edit: "deny", bash: "deny", task: "deny" },
    });
  });

  it("denies every tool on an intake turn", async () => {
    const { session, done, calls, settles } = setup(undefined, { noTools: true });
    await vi.waitFor(() => expect(settles()).toBe(1), WAIT);
    session.close();
    await done;
    expect(JSON.parse(calls()[0]!.config!).agent.zelio.permission).toEqual({ "*": "deny" });
  });

  it("attaches images as files and removes them when the conversation ends", async () => {
    const { session, done, calls, settles } = setup(undefined, {
      images: [
        { type: "image", mimeType: "image/png", data: Buffer.from("png").toString("base64") },
      ],
    });
    await vi.waitFor(() => expect(settles()).toBe(1), WAIT);
    const file = valueAfter(calls()[0]!.argv, "--file")!;
    expect(file).toMatch(/image-1\.png$/);
    expect(readFileSync(file, "utf8")).toBe("png");
    session.close();
    await done;
    expect(existsSync(file)).toBe(false);
  });

  it("runs a steer as the next turn and settles once for both", async () => {
    const { session, done, calls, settles } = setup("slow");
    session.steer("also cover exports");
    await vi.waitFor(() => expect(calls()).toHaveLength(2), WAIT);
    await vi.waitFor(() => expect(settles()).toBe(1), WAIT);
    expect(calls()[1]!.argv.at(-1)).toBe("also cover exports");
    session.close();
    await done;
    expect(settles()).toBe(1);
  });

  it("settles an interrupted turn cleanly, keeping the conversation open", async () => {
    const { session, events, done, calls, settles } = setup("hang");
    await vi.waitFor(() => expect(calls()).toHaveLength(1), WAIT);
    session.interrupt();
    await vi.waitFor(() => expect(settles()).toBe(1), WAIT);
    expect(events.some((event) => event.type === "exit")).toBe(false);
    session.close();
    await done;
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });
  });

  it("fails the conversation with the error OpenCode reported", async () => {
    const { events, done } = setup("fail");
    await done;
    expect(events.at(-1)).toMatchObject({
      type: "exit",
      code: 1,
      stderr: expect.stringContaining("Insufficient Balance"),
    });
  });
});
