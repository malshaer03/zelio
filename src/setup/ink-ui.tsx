import { Box, render, Static, Text } from "ink";
import { useSyncExternalStore } from "react";

import { Confirm, Pause, Select, Spinner } from "./components.js";
import type { Choice, SetupUi } from "./onboarding.js";

export const CANCELLED_MESSAGE = "Setup cancelled.";

/** Longer than Ink's render throttle, so queued lines reach the screen. */
const FLUSH_MS = 100;

type Tone = "header" | "status" | "answer" | "success" | "failure";

interface Line {
  id: number;
  tone: Tone;
  label: string;
  value?: string;
}

type NewLine = Omit<Line, "id">;

interface SelectPrompt {
  id: number;
  kind: "select";
  title: string;
  choices: Choice<unknown>[];
  onSubmit: (choice: Choice<unknown>) => void;
  onAbort: () => void;
}

interface ConfirmPrompt {
  id: number;
  kind: "confirm";
  question: string;
  defaultYes: boolean;
  onSubmit: (answer: boolean) => void;
  onAbort: () => void;
}

interface PausePrompt {
  id: number;
  kind: "pause";
  message: string;
  onSubmit: () => void;
  onAbort: () => void;
}

interface SpinnerPrompt {
  id: number;
  kind: "spinner";
  label: string;
}

type Prompt = SelectPrompt | ConfirmPrompt | PausePrompt | SpinnerPrompt;

interface UiState {
  lines: Line[];
  prompt: Prompt | null;
}

interface UiStore {
  getState(): UiState;
  subscribe(listener: () => void): () => void;
  update(next: (state: UiState) => UiState): void;
}

export interface InkUiIo {
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  /**
   * Overrides Ink's interactive detection. Ink renders only the final frame
   * when `CI` is set, so a test that drives the prompts must force it on.
   */
  interactive?: boolean;
}

function createUiStore(initial: UiState): UiStore {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(next) {
      state = next(state);
      for (const listener of listeners) listener();
    },
  };
}

function LineView({ line }: { line: Line }) {
  if (line.tone === "header")
    return (
      <Text bold color="cyan">
        {line.label}
      </Text>
    );
  if (line.tone === "answer") {
    return (
      <Text>
        {line.label} <Text color="green">{line.value}</Text>
      </Text>
    );
  }
  if (line.tone === "success") {
    return (
      <Text>
        <Text color="green">✔</Text> {line.label}
      </Text>
    );
  }
  if (line.tone === "failure") {
    return (
      <Text>
        <Text color="red">✖</Text> {line.label}
      </Text>
    );
  }
  return <Text>{line.label}</Text>;
}

function ActivePrompt({ prompt }: { prompt: Prompt }) {
  switch (prompt.kind) {
    case "select":
      return (
        <Select
          title={prompt.title}
          choices={prompt.choices}
          onSubmit={prompt.onSubmit}
          onAbort={prompt.onAbort}
        />
      );
    case "confirm":
      return (
        <Confirm
          question={prompt.question}
          defaultYes={prompt.defaultYes}
          onSubmit={prompt.onSubmit}
          onAbort={prompt.onAbort}
        />
      );
    case "pause":
      return <Pause message={prompt.message} onSubmit={prompt.onSubmit} onAbort={prompt.onAbort} />;
    case "spinner":
      return <Spinner label={prompt.label} />;
  }
}

function App({ store }: { store: UiStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  return (
    <Box flexDirection="column">
      <Static items={state.lines}>{(line) => <LineView key={line.id} line={line} />}</Static>
      {state.prompt ? <ActivePrompt prompt={state.prompt} /> : null}
    </Box>
  );
}

/**
 * Setup prompts rendered by one persistent Ink app. Finished lines go through
 * `<Static>`; at most one prompt is active at a time.
 */
export function createInkUi(io: InkUiIo = {}): SetupUi & { close(): Promise<void> } {
  const store = createUiStore({
    lines: [{ id: 0, tone: "header", label: "Zelio setup" }],
    prompt: null,
  });
  let counter = 1;
  const nextId = (): number => counter++;

  const show = (prompt: Prompt): void => {
    store.update((state) => ({ ...state, prompt }));
  };

  // Clears the prompt and appends its answered line, but only if that prompt is
  // still the active one. A repeated key press or a close() after answering is ignored.
  const settle = (id: number, line: NewLine | null): boolean => {
    if (store.getState().prompt?.id !== id) return false;
    store.update((state) => ({
      ...state,
      prompt: null,
      lines: line ? [...state.lines, { ...line, id: nextId() }] : state.lines,
    }));
    return true;
  };

  const instance = render(<App store={store} />, {
    stdin: io.stdin ?? process.stdin,
    stdout: io.stdout ?? process.stdout,
    exitOnCtrlC: false,
    // Output goes through <Static>; patching the global console is not needed.
    patchConsole: false,
    ...(io.interactive === undefined ? {} : { interactive: io.interactive }),
  });
  let closed = false;

  return {
    select<T>(title: string, choices: Choice<T>[]): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const id = nextId();
        show({
          id,
          kind: "select",
          title,
          choices,
          onSubmit: (choice) => {
            if (settle(id, { tone: "answer", label: title, value: choice.label })) {
              resolve(choice.value as T);
            }
          },
          onAbort: () => {
            if (settle(id, null)) reject(new Error(CANCELLED_MESSAGE));
          },
        });
      });
    },

    confirm(question: string, defaultYes = true): Promise<boolean> {
      return new Promise<boolean>((resolve, reject) => {
        const id = nextId();
        show({
          id,
          kind: "confirm",
          question,
          defaultYes,
          onSubmit: (answer) => {
            if (settle(id, { tone: "answer", label: question, value: answer ? "Yes" : "No" })) {
              resolve(answer);
            }
          },
          onAbort: () => {
            if (settle(id, null)) reject(new Error(CANCELLED_MESSAGE));
          },
        });
      });
    },

    pause(message: string): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        const id = nextId();
        show({
          id,
          kind: "pause",
          message,
          onSubmit: () => {
            if (settle(id, null)) resolve();
          },
          onAbort: () => {
            if (settle(id, null)) reject(new Error(CANCELLED_MESSAGE));
          },
        });
      });
    },

    status(line: string): void {
      store.update((state) => ({
        ...state,
        lines: [...state.lines, { id: nextId(), tone: "status", label: line }],
      }));
    },

    spinner<T>(label: string, work: () => Promise<T>): Promise<T> {
      const id = nextId();
      show({ id, kind: "spinner", label });
      // The Promise constructor turns a synchronous throw from work() into a rejection.
      const run = new Promise<T>((resolve) => {
        resolve(work());
      });
      return run.then(
        (value) => {
          settle(id, { tone: "success", label });
          return value;
        },
        (error: unknown) => {
          settle(id, { tone: "failure", label });
          throw error;
        },
      );
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      const active = store.getState().prompt;
      // Rejects a pending select, confirm or pause so its caller does not hang.
      if (active && active.kind !== "spinner") active.onAbort();
      store.update((state) => ({ ...state, prompt: null }));
      // Ink paints on a throttle; unmounting before it fires drops the lines
      // queued last, such as the final answer.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, FLUSH_MS);
      });
      instance.unmount();
    },
  };
}
