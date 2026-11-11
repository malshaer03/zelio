import { PassThrough } from "node:stream";

import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Confirm, Pause, Select, Spinner } from "../src/setup/components.js";
import { createInkUi } from "../src/setup/ink-ui.js";
import type { Choice, SetupUi } from "../src/setup/onboarding.js";

const DOWN = "\u001B[B";
const UP = "\u001B[A";
const ENTER = "\r";
const CTRL_C = "\u0003";
const ESCAPE = "\u001B";
const WAIT = { timeout: 15_000 };

function plain(text: string | undefined): string {
  // oxlint-disable-next-line no-control-regex
  return (text ?? "").replace(/\u001B\[[0-9;]*m/g, "");
}

const choices: Choice<string>[] = [
  { label: "Codex", hint: "OpenAI", value: "codex" },
  { label: "Claude Code", value: "claude" },
  { label: "Pi", value: "pi" },
];

// Ink 8 reads keys through a 'readable' listener, attached in an effect after
// the first commit, so wait for it before writing keys.
async function waitForKeyListener(stream: { listenerCount(event: string): number }): Promise<void> {
  await vi.waitFor(() => {
    expect(stream.listenerCount("readable")).toBeGreaterThan(0);
  }, WAIT);
}

function fakeIo() {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => undefined,
    ref: () => undefined,
    unref: () => undefined,
  });
  const stdout = Object.assign(new PassThrough(), { isTTY: false, columns: 80, rows: 24 });
  const chunks: string[] = [];
  stdout.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
  return {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    output: () => chunks.join(""),
  };
}

function intervalHandleFor(spy: ReturnType<typeof vi.spyOn>, ms: number): unknown {
  const index = spy.mock.calls.findIndex((args: unknown[]) => args[1] === ms);
  return index < 0 ? undefined : spy.mock.results[index]?.value;
}

function deferred(): { promise: Promise<void>; release: () => void } {
  const latch: { resolve?: () => void } = {};
  const promise = new Promise<void>((resolve) => {
    latch.resolve = resolve;
  });
  return {
    promise,
    release: () => {
      latch.resolve?.();
    },
  };
}

const openUis: Array<SetupUi & { close(): void }> = [];

afterEach(() => {
  for (const ui of openUis.splice(0)) {
    ui.close();
  }
  vi.restoreAllMocks();
});

describe("Select", () => {
  it("renders the title, choices, cursor and hints", async () => {
    const { lastFrame, unmount } = render(
      <Select title="Pick a harness" choices={choices} onSubmit={vi.fn()} onAbort={vi.fn()} />,
    );
    await vi.waitFor(() => {
      const frame = plain(lastFrame());
      expect(frame).toContain("Pick a harness");
      expect(frame).toContain("❯ Codex");
      expect(frame).toContain("OpenAI");
      expect(frame).toContain("Claude Code");
      expect(frame).toContain("Pi");
    }, WAIT);
    unmount();
  });

  it("submits the second choice after arrow-down and Enter", async () => {
    const onSubmit = vi.fn();
    const { stdin, unmount } = render(
      <Select title="Pick" choices={choices} onSubmit={onSubmit} onAbort={vi.fn()} />,
    );
    await waitForKeyListener(stdin);
    stdin.write(DOWN);
    stdin.write(ENTER);
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(choices[1]);
    }, WAIT);
    unmount();
  });

  it("wraps around when moving up from the first choice", async () => {
    const onSubmit = vi.fn();
    const { stdin, unmount } = render(
      <Select title="Pick" choices={choices} onSubmit={onSubmit} onAbort={vi.fn()} />,
    );
    await waitForKeyListener(stdin);
    stdin.write(UP);
    stdin.write(ENTER);
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(choices[2]);
    }, WAIT);
    unmount();
  });

  it("picks a choice directly with a digit key", async () => {
    const onSubmit = vi.fn();
    const { stdin, unmount } = render(
      <Select title="Pick" choices={choices} onSubmit={onSubmit} onAbort={vi.fn()} />,
    );
    await waitForKeyListener(stdin);
    stdin.write("9");
    stdin.write("2");
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    }, WAIT);
    expect(onSubmit).toHaveBeenCalledWith(choices[1]);
    unmount();
  });

  it("aborts on Ctrl-C", async () => {
    const onAbort = vi.fn();
    const { stdin, unmount } = render(
      <Select title="Pick" choices={choices} onSubmit={vi.fn()} onAbort={onAbort} />,
    );
    await waitForKeyListener(stdin);
    stdin.write(CTRL_C);
    await vi.waitFor(() => {
      expect(onAbort).toHaveBeenCalledTimes(1);
    }, WAIT);
    unmount();
  });
});

describe("Confirm", () => {
  it("shows [Y/n] and takes the default on Enter when defaultYes", async () => {
    const onSubmit = vi.fn();
    const { lastFrame, stdin, unmount } = render(
      <Confirm question="Install Codex?" defaultYes onSubmit={onSubmit} onAbort={vi.fn()} />,
    );
    await vi.waitFor(() => {
      expect(plain(lastFrame())).toContain("Install Codex? [Y/n]");
    }, WAIT);
    await waitForKeyListener(stdin);
    stdin.write(ENTER);
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(true);
    }, WAIT);
    unmount();
  });

  it("shows [y/N] and answers from the y and n keys", async () => {
    const onSubmit = vi.fn();
    const { lastFrame, stdin, unmount } = render(
      <Confirm question="Overwrite?" defaultYes={false} onSubmit={onSubmit} onAbort={vi.fn()} />,
    );
    await vi.waitFor(() => {
      expect(plain(lastFrame())).toContain("Overwrite? [y/N]");
    }, WAIT);
    await waitForKeyListener(stdin);
    stdin.write("n");
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenLastCalledWith(false);
    }, WAIT);
    stdin.write("y");
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenLastCalledWith(true);
    }, WAIT);
    unmount();
  });
});

describe("Pause", () => {
  it("shows the message and resolves on Enter", async () => {
    const onSubmit = vi.fn();
    const { lastFrame, stdin, unmount } = render(
      <Pause message="Log in, then check again." onSubmit={onSubmit} onAbort={vi.fn()} />,
    );
    await vi.waitFor(() => {
      const frame = plain(lastFrame());
      expect(frame).toContain("Log in, then check again.");
      expect(frame).toContain("Press Enter to continue");
    }, WAIT);
    await waitForKeyListener(stdin);
    stdin.write(ENTER);
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    }, WAIT);
    unmount();
  });

  it("aborts on Escape", async () => {
    const onAbort = vi.fn();
    const { stdin, unmount } = render(
      <Pause message="Wait" onSubmit={vi.fn()} onAbort={onAbort} />,
    );
    await waitForKeyListener(stdin);
    stdin.write(ESCAPE);
    await vi.waitFor(() => {
      expect(onAbort).toHaveBeenCalledTimes(1);
    }, WAIT);
    unmount();
  });
});

describe("Spinner", () => {
  it("renders its label and clears its interval on unmount", async () => {
    const setSpy = vi.spyOn(globalThis, "setInterval");
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const { lastFrame, unmount } = render(<Spinner label="Installing Codex" />);
    await vi.waitFor(() => {
      expect(plain(lastFrame())).toContain("Installing Codex");
    }, WAIT);
    const handle = intervalHandleFor(setSpy, 80);
    expect(handle).toBeDefined();
    unmount();
    expect(clearSpy).toHaveBeenCalledWith(handle);
  });
});

describe("createInkUi", () => {
  it("select resolves through the real store and prints the answer", async () => {
    const io = fakeIo();
    const ui = createInkUi(io);
    openUis.push(ui);
    const picked = ui.select("Harness", choices);
    await waitForKeyListener(io.stdin);
    io.stdin.write(DOWN);
    io.stdin.write(ENTER);
    await expect(picked).resolves.toBe("claude");
    ui.close();
    expect(io.output()).toContain("Zelio setup");
    expect(io.output()).toContain("Harness");
    expect(io.output()).toContain("Claude Code");
  });

  it("confirm resolves with the default on Enter", async () => {
    const io = fakeIo();
    const ui = createInkUi(io);
    openUis.push(ui);
    const answer = ui.confirm("Continue?");
    await waitForKeyListener(io.stdin);
    io.stdin.write(ENTER);
    await expect(answer).resolves.toBe(true);
    ui.close();
  });

  it("pause resolves on Enter", async () => {
    const io = fakeIo();
    const ui = createInkUi(io);
    openUis.push(ui);
    const paused = ui.pause("Log in, then check again.");
    await waitForKeyListener(io.stdin);
    io.stdin.write(ENTER);
    await expect(paused).resolves.toBeUndefined();
    ui.close();
  });

  it("Ctrl-C rejects the active prompt with Setup cancelled.", async () => {
    const io = fakeIo();
    const ui = createInkUi(io);
    openUis.push(ui);
    const answer = ui.select("Harness", choices);
    await waitForKeyListener(io.stdin);
    io.stdin.write(CTRL_C);
    await expect(answer).rejects.toThrow("Setup cancelled.");
    ui.close();
  });

  it("status lines are printed and need no prompt", async () => {
    const io = fakeIo();
    const ui = createInkUi(io);
    openUis.push(ui);
    ui.status("Codex 0.150.0 found");
    // A prompt's key listener only attaches after a commit, so once it is up the
    // status line has been rendered too.
    const pending = ui.pause("Checking");
    await waitForKeyListener(io.stdin);
    ui.close();
    await expect(pending).rejects.toThrow("Setup cancelled.");
    expect(io.output()).toContain("Codex 0.150.0 found");
  });

  it("spinner resolves with the work result and clears its interval", async () => {
    const setSpy = vi.spyOn(globalThis, "setInterval");
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const io = fakeIo();
    const ui = createInkUi(io);
    openUis.push(ui);
    const gate = deferred();
    const pending = ui.spinner("Installing", async () => {
      await gate.promise;
      return 42;
    });
    await vi.waitFor(() => {
      expect(intervalHandleFor(setSpy, 80)).toBeDefined();
    }, WAIT);
    const handle = intervalHandleFor(setSpy, 80);
    gate.release();
    await expect(pending).resolves.toBe(42);
    await vi.waitFor(() => {
      expect(clearSpy).toHaveBeenCalledWith(handle);
    }, WAIT);
    ui.close();
  });

  it("spinner rejects when work rejects", async () => {
    const io = fakeIo();
    const ui = createInkUi(io);
    openUis.push(ui);
    await expect(ui.spinner("Failing", () => Promise.reject(new Error("boom")))).rejects.toThrow(
      "boom",
    );
    ui.close();
  });

  it("close() is idempotent and rejects a pending prompt", async () => {
    const io = fakeIo();
    const ui = createInkUi(io);
    const answer = ui.select("Harness", choices);
    await waitForKeyListener(io.stdin);
    ui.close();
    await expect(answer).rejects.toThrow("Setup cancelled.");
    expect(() => {
      ui.close();
    }).not.toThrow();
  });

  it("prints the last answered line before it unmounts", async () => {
    const io = fakeIo();
    const ui = createInkUi(io);
    const answer = ui.select("Developer model", choices);
    await waitForKeyListener(io.stdin);
    io.stdin.write(ENTER);
    await expect(answer).resolves.toBe("codex");
    ui.status("Saved.");
    await ui.close();
    const output = plain(io.output());
    expect(output).toContain("Developer model Codex");
    expect(output).toContain("Saved.");
  });

  it("scrolls a long list in a fixed window instead of drawing every row", async () => {
    const many: Choice<string>[] = Array.from({ length: 40 }, (_, i) => ({
      label: `model-${i}`,
      value: `model-${i}`,
    }));
    const view = render(
      <Select title="Planner model" choices={many} onSubmit={() => {}} onAbort={() => {}} />,
    );
    await waitForKeyListener(view.stdin);
    const first = plain(view.lastFrame());
    expect(first).toContain("model-0");
    expect(first).toContain("model-7");
    expect(first).not.toContain("model-20");
    expect(first).toContain("32 more");
    for (let i = 0; i < 20; i++) view.stdin.write(DOWN);
    await vi.waitFor(() => {
      const frame = plain(view.lastFrame());
      expect(frame).toContain("❯ model-20");
      expect(frame).not.toContain("model-0\n");
    }, WAIT);
  });
});
