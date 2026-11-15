// @vitest-environment happy-dom
import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const terminalMocks = vi.hoisted(() => ({
  instances: [] as Array<{
    data: ((value: string) => void) | null;
    writes: string[];
  }>,
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    data: ((value: string) => void) | null = null;
    writes: string[] = [];
    cols = 80;
    rows = 24;
    constructor() {
      terminalMocks.instances.push(this);
    }
    loadAddon() {}
    open() {}
    fit() {}
    focus() {}
    onData(callback: (value: string) => void) {
      this.data = callback;
      return { dispose() {} };
    }
    write(value: string) {
      this.writes.push(value);
    }
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

import type { TerminalSession } from "../src/server/terminal.js";
import {
  TerminalPanel,
  useTerminalShortcut,
  type TerminalApi,
} from "../src/web/components/terminal-panel.js";

function session(over: Partial<TerminalSession> = {}): TerminalSession {
  return {
    id: "s1",
    shell: "/bin/zsh",
    cwd: "/repos/zelio",
    label: "zsh zelio",
    cols: 80,
    rows: 24,
    exited: false,
    exitCode: null,
    ...over,
  };
}

/**
 * The server as the panel sees it. No shell is spawned and no stream is
 * opened: what a real pty does is the server test's job.
 */
function fakeApi(sessions: TerminalSession[]) {
  const list = [...sessions];
  const api = {
    list: vi.fn(async () => [...list]),
    created: [] as TerminalSession[],
    terminalSessions: async () => [...list],
    createTerminalSession: async (size: { cols: number; rows: number }) => {
      const created = session({ id: `s${list.length + 1}`, cols: size.cols, rows: size.rows });
      list.push(created);
      api.created.push(created);
      return created;
    },
    terminalInput: async () => undefined,
    resizeTerminal: async () => undefined,
    terminalOutput: () =>
      ({
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        close: () => undefined,
      }) as unknown as EventSource,
  };
  return api satisfies TerminalApi;
}

const containers: HTMLElement[] = [];
let root: Root | undefined;

beforeEach(() => {
  terminalMocks.instances.length = 0;
  const container = document.createElement("div");
  document.body.append(container);
  containers.push(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  for (const container of containers.splice(0)) container.remove();
});

function render(element: ReactElement): void {
  act(() => root?.render(element));
}

function click(element: Element | null): void {
  expect(element).not.toBeNull();
  act(() => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function byLabel(label: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
}

function railLabels(): string[] {
  return [...document.querySelectorAll<HTMLElement>('nav[aria-label="Sessions"] li')].map(
    (item) => item.textContent ?? "",
  );
}

describe("the bottom terminal panel", () => {
  it("stays out of the way until it is opened", () => {
    const api = fakeApi([session()]);
    const onClose = vi.fn();
    render(createElement(TerminalPanel, { open: false, onClose, api }));

    expect(document.querySelector('[aria-label="Terminal"]')).toBeNull();
    expect(api.created).toHaveLength(0);
  });

  it("offers + for a new shell and a rail listing every session", async () => {
    const api = fakeApi([session()]);
    render(
      createElement(TerminalPanel, {
        open: true,
        onClose: () => undefined,
        api,
        screen: () => createElement("p", null, "screen"),
      }),
    );

    await act(async () => undefined);
    expect(railLabels()).toEqual(["zsh zelio"]);

    click(byLabel("Start a session"));
    await act(async () => undefined);

    expect(api.created).toHaveLength(1);
    expect(railLabels()).toEqual(["zsh zelio", "zsh zelio"]);
  });

  it("shows an error when a shell cannot start", async () => {
    const api = fakeApi([]);
    api.createTerminalSession = async () => {
      throw new Error("node-pty could not start");
    };
    render(createElement(TerminalPanel, { open: true, onClose: () => undefined, api }));

    await act(async () => undefined);
    expect(byLabel("Terminal")?.textContent).toContain("node-pty could not start");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "node-pty could not start",
    );
  });

  it("starts one shell when the board has none, rather than an empty panel", async () => {
    const api = fakeApi([]);
    render(
      createElement(TerminalPanel, {
        open: true,
        onClose: () => undefined,
        api,
        screen: () => createElement("p", null, "screen"),
      }),
    );

    await act(async () => undefined);
    expect(api.created).toHaveLength(1);
    expect(railLabels()).toHaveLength(1);
  });

  it("displays streamed shell output and reports a lost connection", async () => {
    const api = fakeApi([session()]);
    let errorListener: EventListener | undefined;
    let dataListener: EventListener | undefined;
    const source = {
      addEventListener: vi.fn((name: string, listener: EventListener) => {
        if (name === "error") errorListener = listener;
        if (name === "data") dataListener = listener;
      }),
      removeEventListener: vi.fn(),
      close: vi.fn(),
    } as unknown as EventSource;
    api.terminalOutput = () => source;
    render(createElement(TerminalPanel, { open: true, onClose: () => undefined, api }));
    await act(async () => undefined);

    expect(terminalMocks.instances).toHaveLength(1);
    act(() =>
      dataListener?.(
        new MessageEvent("data", {
          data: JSON.stringify({
            type: "data",
            data: "UNIQUE-TERMINAL-OUTPUT",
          }),
        }),
      ),
    );
    expect(terminalMocks.instances[0]?.writes).toContain("UNIQUE-TERMINAL-OUTPUT");
    act(() => errorListener?.(new Event("error")));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("connection lost");
  });

  it("shows input failures instead of ignoring them", async () => {
    const api = fakeApi([session()]);
    api.terminalInput = async () => {
      throw new Error("session disappeared");
    };
    render(createElement(TerminalPanel, { open: true, onClose: () => undefined, api }));
    await act(async () => undefined);

    await act(async () => {
      terminalMocks.instances[0]?.data?.("x");
      await Promise.resolve();
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("session disappeared");
  });

  it("lists a shell that ended as exited instead of pretending it reconnects", async () => {
    const api = fakeApi([
      session(),
      session({ id: "s2", label: "zsh plans", exited: true, exitCode: 0 }),
    ]);
    render(
      createElement(TerminalPanel, {
        open: true,
        onClose: () => undefined,
        api,
        screen: () => createElement("p", null, "screen"),
      }),
    );

    await act(async () => undefined);
    const labels = railLabels();
    expect(labels[1]).toContain("exited 0");
    expect(labels[0]).not.toContain("exited");
    expect(document.querySelector('[aria-label="running"]')).not.toBeNull();
  });

  it("hides the panel without ending its sessions", async () => {
    const api = fakeApi([session()]);
    const onClose = vi.fn();
    const view = (open: boolean) =>
      createElement(TerminalPanel, {
        open,
        onClose,
        api,
        screen: () => createElement("p", null, "screen"),
      });

    render(view(true));
    await act(async () => undefined);
    click(byLabel("Hide terminal"));

    expect(onClose).toHaveBeenCalledTimes(1);
    // The panel itself never deletes: hiding is a layout choice, not an exit.
    expect(Object.keys(api)).not.toContain("deleteTerminalSession");
    expect(api.created).toHaveLength(0);
  });
});

/**
 * The board's side of ⌘J: a toggle that has to work in both directions, from
 * the keydown the browser sends rather than from a click.
 */
function ShortcutBoard({ api }: { api: TerminalApi }) {
  const [open, setOpen] = useState(false);
  useTerminalShortcut(() => setOpen((current) => !current));
  return createElement(
    "div",
    null,
    createElement("p", null, open ? "open" : "closed"),
    createElement(TerminalPanel, {
      open,
      onClose: () => setOpen(false),
      api,
      screen: () => createElement("p", null, "screen"),
    }),
  );
}

function pressJ(): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", metaKey: true, bubbles: true }));
  });
}

describe("⌘J", () => {
  it("opens the panel from the board and closes it again", async () => {
    const api = fakeApi([session()]);
    render(createElement(ShortcutBoard, { api }));
    await act(async () => undefined);

    expect(byLabel("Terminal")).toBeNull();

    pressJ();
    await act(async () => undefined);
    expect(byLabel("Terminal")).not.toBeNull();

    pressJ();
    await act(async () => undefined);
    expect(byLabel("Terminal")).toBeNull();
  });

  it("leaves the shells alone while the panel is closed", async () => {
    const api = fakeApi([session()]);
    render(createElement(ShortcutBoard, { api }));
    await act(async () => undefined);
    pressJ();
    await act(async () => undefined);
    pressJ();

    expect(api.created).toHaveLength(0);
  });
});
