import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";

import type { Choice } from "./onboarding.js";

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const SPINNER_INTERVAL_MS = 80;

export interface SelectProps<T> {
  title: string;
  choices: Choice<T>[];
  onSubmit: (choice: Choice<T>) => void;
  onAbort: () => void;
}

export interface ConfirmProps {
  question: string;
  defaultYes: boolean;
  onSubmit: (answer: boolean) => void;
  onAbort: () => void;
}

export interface PauseProps {
  message: string;
  onSubmit: () => void;
  onAbort: () => void;
}

export interface SpinnerProps {
  label: string;
}

// Ctrl-C, Escape and q all cancel a prompt.
function isAbortKey(input: string, key: { ctrl: boolean; escape: boolean }): boolean {
  return (key.ctrl && input === "c") || key.escape || input === "q";
}

/** Rows a select shows at once. */
const VISIBLE_ROWS = 8;

export function Select<T>({ title, choices, onSubmit, onAbort }: SelectProps<T>) {
  const [index, setIndex] = useState(0);
  const indexRef = useRef(0);

  const focus = (next: number): void => {
    indexRef.current = next;
    setIndex(next);
  };

  useInput((input, key) => {
    if (isAbortKey(input, key)) {
      onAbort();
      return;
    }
    const count = choices.length;
    if (count === 0) return;
    if (key.upArrow || input === "k") {
      focus((indexRef.current - 1 + count) % count);
      return;
    }
    if (key.downArrow || input === "j") {
      focus((indexRef.current + 1) % count);
      return;
    }
    if (key.return) {
      const choice = choices[indexRef.current];
      if (choice) onSubmit(choice);
      return;
    }
    if (count <= 9 && /^[1-9]$/.test(input)) {
      const choice = choices[Number(input) - 1];
      if (choice) onSubmit(choice);
    }
  });

  // A long list (pi lists hundreds of models) scrolls in a fixed window; a list
  // taller than the terminal makes Ink repaint the whole screen on every key.
  const start = Math.max(
    0,
    Math.min(index - Math.floor(VISIBLE_ROWS / 2), choices.length - VISIBLE_ROWS),
  );
  const end = Math.min(choices.length, start + VISIBLE_ROWS);

  return (
    <Box flexDirection="column">
      <Text bold>{title}</Text>
      {start > 0 ? <Text dimColor>{"  ↑ " + start + " more"}</Text> : null}
      {choices.slice(start, end).map((choice, offset) => {
        const focused = start + offset === index;
        return (
          <Box key={start + offset}>
            <Text color={focused ? "cyan" : undefined}>{focused ? "❯ " : "  "}</Text>
            <Text bold={focused}>{choice.label}</Text>
            {choice.hint ? <Text dimColor>{"  " + choice.hint}</Text> : null}
          </Box>
        );
      })}
      {end < choices.length ? (
        <Text dimColor>{"  ↓ " + (choices.length - end) + " more"}</Text>
      ) : null}
      <Text dimColor>↑/↓ move · Enter choose</Text>
    </Box>
  );
}

export function Confirm({ question, defaultYes, onSubmit, onAbort }: ConfirmProps) {
  useInput((input, key) => {
    if (isAbortKey(input, key)) {
      onAbort();
      return;
    }
    if (input === "y" || input === "Y") {
      onSubmit(true);
      return;
    }
    if (input === "n" || input === "N") {
      onSubmit(false);
      return;
    }
    if (key.return) onSubmit(defaultYes);
  });

  return (
    <Text>
      <Text bold>{question}</Text> <Text dimColor>{defaultYes ? "[Y/n]" : "[y/N]"}</Text>
    </Text>
  );
}

export function Pause({ message, onSubmit, onAbort }: PauseProps) {
  useInput((input, key) => {
    if (isAbortKey(input, key)) {
      onAbort();
      return;
    }
    if (key.return) onSubmit();
  });

  return (
    <Box flexDirection="column">
      <Text>{message}</Text>
      <Text dimColor>Press Enter to continue</Text>
    </Box>
  );
}

export function Spinner({ label }: SpinnerProps) {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setFrame((current) => (current + 1) % SPINNER_FRAMES.length);
    }, SPINNER_INTERVAL_MS);
    return () => {
      clearInterval(timer);
    };
  }, []);

  return (
    <Text>
      <Text color="cyan">{SPINNER_FRAMES[frame]}</Text> {label}
    </Text>
  );
}
