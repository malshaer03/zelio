// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/web/App.js";

/** The microphone is the one thing a test environment does not have. */
const microphone = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("../src/web/lib/voice.js", async (original) => ({
  ...(await original<typeof import("../src/web/lib/voice.js")>()),
  startCapture: microphone.start,
}));

class QuietEventSource {
  addEventListener(): void {}
  close(): void {}
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const questions = {
  reply: "One decision first.",
  cards: [],
  questions: [
    {
      id: "q",
      text: "Which day?",
      derived: false,
      options: [
        { id: "mon", label: "Monday", cost: "", recommended: false },
        { id: "fri", label: "Friday", cost: "", recommended: false },
      ],
    },
  ],
};
const drafts = {
  reply: "Here it is.",
  questions: [],
  cards: [
    {
      id: "c1",
      title: "Weekly digests",
      goal: "Digests go out weekly.",
      out_of_scope: "Daily mail.",
      acceptance: "A digest arrives every Monday.",
      likely_files: ["src/digest.ts"],
      verify: [{ label: "digest test", command: "pnpm test test/digest.test.ts" }],
      context: [],
      rationale: "",
      assumed: [],
      decided: [],
    },
  ],
};

const ticket = {
  ...drafts.cards[0],
  id: "T-1",
  attachments: [],
  state: "proposed",
  profile: null,
  blocker_kind: null,
  blocker_reason: null,
  blocker_unblock: null,
  prepare_error: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  confirmed_at: null,
};

/** A response the test decides when to send, so "while hidden" is observable. */
function held() {
  let send!: (body: unknown) => void;
  const response = new Promise<Response>((resolve) => {
    send = (body) => resolve(json(body));
  });
  return { response, send };
}

/**
 * Everything through App, the way a person reaches it: the New task buttons and
 * the keyboard, with stubs stopping at `/api/*`.
 */
describe("hiding the new-task dialog through App", () => {
  let container: HTMLDivElement;
  let root: Root;
  /** Every planner request, in order. */
  let planner: string[];
  let alerts: string[];
  let created: number;
  let intent: ReturnType<typeof held>;
  let followUp: ReturnType<typeof held>;
  let creating: Promise<void> | null;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.setItem("zelio.token", "test-token");
    window.location.hash = "#/board";
    planner = [];
    alerts = [];
    created = 0;
    intent = held();
    followUp = held();
    creating = null;
    microphone.start.mockReset();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:shot");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("EventSource", QuietEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.href).pathname;
        if (path === "/api/tickets" && init?.method === "POST") {
          await creating;
          created += 1;
          return json({ ticket }, 201);
        }
        switch (path) {
          case "/api/orchestrator/intent":
            planner.push(path);
            return intent.response;
          case "/api/orchestrator/messages":
            planner.push(path);
            return followUp.response;
          case "/api/orchestrator/planner-question":
            alerts.push(JSON.parse(String(init?.body)).conversationId);
            return json({ status: "accepted" });
          case "/api/attachments":
            return json({ attachment: { path: ".zelio/attachments/x.png" } });
          case "/api/me":
            return json({ principal: { kind: "local" }, capabilities: [], build: "test" });
          case "/api/snapshot":
            return json({
              rev: 1,
              tickets: [],
              runs: {},
              costs: {},
              turnStatus: null,
              runStatuses: [],
              serverTime: new Date().toISOString(),
            });
          case "/api/profiles":
            return json({ profiles: [] });
          case "/api/orchestrator":
            return json({ conversation: { messages: [], plan: null } });
          case "/api/workflows":
            return json({ workflows: {} });
          case "/api/settings":
            return json({
              settings: { maxAgents: 2, plannerThinking: "high", testsFirstEnabled: true },
            });
          case "/api/repo":
            return json({ name: "zelio", indexing: false, index: null });
          case "/api/repos":
            return json({ home: { name: "zelio", root: "/repo" }, repos: [] });
          case "/api/voice":
            return json({
              ready: true,
              bin: "",
              server: "",
              model: "",
              canPrepare: false,
              reason: null,
            });
          case "/api/setup":
            return json({
              setup: { version: 1, harness: "pi", effectiveHarness: "pi", completedAt: null },
            });
          default:
            return json({});
        }
      }),
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const render = async () => {
    await act(async () => {
      root.render(createElement(App));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("Write one down"), {
      timeout: 15_000,
    });
  };

  const find = <T extends Element>(selector: string) => document.querySelector<T>(selector);
  const dialog = () => find<HTMLElement>('[role="dialog"][aria-label="New task"]');
  /** Mounted but off screen: the attribute and the class both have to say so. */
  const hidden = () => {
    const curtain = dialog()!.parentElement!;
    expect(curtain.classList.contains("hidden")).toBe(curtain.hidden);
    expect(curtain.classList.contains("flex")).toBe(!curtain.hidden);
    return curtain.hidden;
  };
  const description = () => find<HTMLTextAreaElement>('textarea[aria-label="Describe the task"]')!;
  const topButton = () => find<HTMLButtonElement>('button[title="New task (n)"]')!;
  const todoButton = () =>
    [...document.querySelectorAll<HTMLButtonElement>('[data-column="todo"] button')].find(
      (button) => button.textContent?.includes("Write one down"),
    )!;
  const dots = () => [topButton(), todoButton()].map((b) => !!b.querySelector("[data-draft-dot]"));
  const named = (text: string) =>
    [...dialog()!.querySelectorAll("button")].find((button) => button.textContent === text)!;

  const click = (element: HTMLElement) =>
    act(async () => {
      element.focus();
      element.click();
    });
  const press = (key: string, target: EventTarget = document.activeElement ?? document.body) =>
    act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  const type = (value: string) => {
    const field = description();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const attach = () => {
    const picker = find<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["png"], "shot.png", { type: "image/png" });
    Object.defineProperty(picker, "files", { value: [file], configurable: true });
    act(() => {
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const closeX = () => click(find<HTMLElement>('button[aria-label="Close new task"]')!);
  const backdrop = () => click(dialog()!.parentElement!);
  const startPlanning = async (text: string) => {
    await click(topButton());
    type(text);
    await click(named("Plan"));
    await vi.waitFor(() => expect(planner).toHaveLength(1), { timeout: 15_000 });
  };

  it("brings back the text, questions, picks and drafts, asking the planner nothing new", async () => {
    await render();
    await click(topButton());
    type("weekly digests");
    attach();
    expect(dots()).toEqual([false, false]);
    await click(named("Plan"));
    await vi.waitFor(() => expect(planner).toHaveLength(1), { timeout: 15_000 });
    const chip = find('button[aria-label^="Planner:"]')!.getAttribute("aria-label");

    await press("Escape");
    expect(hidden()).toBe(true);
    expect(dots()).toEqual([true, true]);

    await click(topButton());
    expect(hidden()).toBe(false);
    expect(dots()).toEqual([false, false]);
    expect(description().value).toBe("weekly digests");
    expect(find('img[alt="shot.png"]')).not.toBeNull();
    expect(find('button[aria-label^="Planner:"]')!.getAttribute("aria-label")).toBe(chip);
    expect(find('button[aria-label="Stop the planner"]')).not.toBeNull();

    // The questions arrive while nobody is looking, and the alert still goes out.
    await closeX();
    await act(async () => intent.send({ conversation: { id: "s1", plan: questions } }));
    await vi.waitFor(() => expect(alerts).toEqual(["s1"]), { timeout: 15_000 });
    expect(hidden()).toBe(true);

    // The board's keys are not the hidden dialog's: no pick, no advance.
    await press("2", document.body);
    await press("Enter", document.body);

    await click(todoButton());
    expect(hidden()).toBe(false);
    expect(dialog()!.getAttribute("data-stage")).toBe("questions");
    expect(dialog()!.textContent).toContain("Which day?");
    expect(find('[aria-label="Question"] [aria-pressed="true"]')).toBeNull();
    // Focus left the button behind the dialog, so the keys reach the question.
    expect(document.activeElement).toBe(document.body);
    await press("2");
    await backdrop();
    expect(hidden()).toBe(true);
    await click(topButton());
    expect(find('[aria-label="Question"] [aria-pressed="true"]')!.textContent).toContain("Friday");
    expect(planner).toHaveLength(1);

    await press("Enter");
    await act(async () => followUp.send({ conversation: { id: "s1", plan: drafts } }));
    await vi.waitFor(() => expect(dialog()!.getAttribute("data-stage")).toBe("review"), {
      timeout: 15_000,
    });
    await closeX();
    expect(dots()).toEqual([true, true]);

    // `n` is New task too.
    await press("n", document.body);
    expect(hidden()).toBe(false);
    expect(dialog()!.getAttribute("data-stage")).toBe("review");
    expect(dialog()!.textContent).toContain("Digests go out weekly.");
    expect(planner).toHaveLength(2);

    await click(named("Discard"));
    await vi.waitFor(() => expect(dialog()).toBeNull(), { timeout: 15_000 });
    expect(dots()).toEqual([false, false]);
    await click(topButton());
    expect(description().value).toBe("");
    expect(find('img[alt="shot.png"]')).toBeNull();
  });

  it("closes an empty dialog outright, with no dot", async () => {
    await render();
    await click(topButton());

    await press("Escape");

    expect(dialog()).toBeNull();
    expect(dots()).toEqual([false, false]);
  });

  it.each(["Finish in auto", "Stop, then Discard", "Skip planning"])(
    "%s after a reopen closes and resets",
    async (choice) => {
      await render();
      if (choice === "Skip planning") {
        await click(topButton());
        type("weekly digests");
      } else {
        await startPlanning("weekly digests");
      }
      await press("Escape");
      await click(topButton());

      if (choice === "Stop, then Discard") {
        await click(named("Stop"));
        await click(named("Discard"));
      } else {
        await click(find<HTMLElement>(`button[aria-label="${choice}"]`)!);
      }

      expect(dialog()).toBeNull();
      // A ticket these exits file takes the Todo column's empty-state button away.
      expect(find("[data-draft-dot]")).toBeNull();
      await click(topButton());
      expect(description().value).toBe("");
      expect(dialog()!.getAttribute("data-stage")).toBe("describe");
    },
  );

  it("closes and resets when a hidden confirmation finishes", async () => {
    let release!: () => void;
    creating = new Promise<void>((resolve) => {
      release = resolve;
    });
    await render();
    await startPlanning("weekly digests");
    await act(async () => intent.send({ conversation: { id: "s1", plan: drafts } }));
    await vi.waitFor(() => expect(named("Confirm")).toBeTruthy(), { timeout: 15_000 });

    await click(named("Confirm"));
    await press("Escape");
    expect(hidden()).toBe(true);
    expect(topButton().querySelector("[data-draft-dot]")).not.toBeNull();

    release();
    await vi.waitFor(() => expect(dialog()).toBeNull(), { timeout: 15_000 });
    expect(created).toBe(1);
    expect(find("[data-draft-dot]")).toBeNull();
    await click(topButton());
    expect(description().value).toBe("");
  });

  it("starts empty, with no dot, after a reload", async () => {
    await render();
    await click(topButton());
    type("weekly digests");
    await press("Escape");
    expect(dots()).toEqual([true, true]);

    act(() => root.unmount());
    root = createRoot(container);
    await render();

    expect(dialog()).toBeNull();
    expect(dots()).toEqual([false, false]);
    await click(topButton());
    expect(description().value).toBe("");
  });

  const dictate = () => click(find<HTMLElement>('button[aria-label="Dictate the description"]')!);

  it("closes the microphone when the dialog is hidden", async () => {
    const capture = { stop: vi.fn(async () => undefined), cancel: vi.fn(), preview: () => null };
    microphone.start.mockResolvedValue(capture);
    await render();
    await click(topButton());
    type("weekly digests");
    await dictate();
    await vi.waitFor(() => expect(find('button[aria-label="Stop dictating"]')).not.toBeNull(), {
      timeout: 15_000,
    });

    await closeX();

    expect(capture.stop).toHaveBeenCalledOnce();
    await click(topButton());
    expect(find('button[aria-label="Dictate the description"]')).not.toBeNull();
    expect(description().value).toBe("weekly digests");
  });

  it("drops a microphone that only opens after the dialog is hidden", async () => {
    const capture = { stop: vi.fn(async () => undefined), cancel: vi.fn(), preview: () => null };
    let open!: (value: typeof capture) => void;
    microphone.start.mockReturnValue(
      new Promise((resolve) => {
        open = resolve;
      }),
    );
    await render();
    await click(topButton());
    type("weekly digests");
    await dictate();
    await vi.waitFor(() => expect(microphone.start).toHaveBeenCalled(), { timeout: 15_000 });

    await closeX();
    await act(async () => open(capture));

    expect(capture.cancel).toHaveBeenCalledOnce();
    expect(find('button[aria-label="Stop dictating"]')).toBeNull();
  });
});
