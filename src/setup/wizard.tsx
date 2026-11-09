import { useState, type ReactElement } from "react";
import { render, Text, useInput } from "ink";

import type { HarnessDetection } from "../run/harnesses.js";

function HarnessPicker({
  harnesses,
  onChoose,
  onCancel,
}: {
  harnesses: HarnessDetection[];
  onChoose: (harness: HarnessDetection) => void;
  onCancel: () => void;
}) {
  const [selected, setSelected] = useState(0);
  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === "c")) onCancel();
    else if (key.upArrow) setSelected((value) => (value + harnesses.length - 1) % harnesses.length);
    else if (key.downArrow) setSelected((value) => (value + 1) % harnesses.length);
    else if (key.return) onChoose(harnesses[selected]!);
  });

  return (
    <>
      <Text bold>Zelio setup</Text>
      <Text>Which harness should run the planner and agents?</Text>
      {harnesses.map((harness, index) => (
        <Text key={harness.id}>
          {index === selected ? "› " : "  "}
          <Text bold={index === selected}>{harness.label}</Text>
          <Text color={harness.installed ? "green" : "yellow"}>
            {harness.installed
              ? `  installed${harness.version ? ` · ${harness.version}` : " · version unknown"}`
              : "  not installed"}
          </Text>
        </Text>
      ))}
      <Text dimColor>↑/↓ select · Enter continue · Esc cancel</Text>
    </>
  );
}

function Confirmation({
  question,
  onAnswer,
  onCancel,
}: {
  question: string;
  onAnswer: (yes: boolean) => void;
  onCancel: () => void;
}) {
  const [yes, setYes] = useState(true);
  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === "c")) onCancel();
    else if (key.leftArrow || key.rightArrow || input === "y" || input === "n") {
      setYes(input === "y" ? true : input === "n" ? false : (value) => !value);
    } else if (key.return) onAnswer(yes);
  });

  return (
    <>
      <Text>{question}</Text>
      <Text>
        {yes ? (
          <Text color="green" bold>
            › Yes
          </Text>
        ) : (
          <Text> Yes</Text>
        )}
        {"  "}
        {!yes ? (
          <Text color="yellow" bold>
            › No
          </Text>
        ) : (
          <Text> No</Text>
        )}
      </Text>
      <Text dimColor>←/→ select · Enter confirm · Esc cancel</Text>
    </>
  );
}

function Continue({
  question,
  onContinue,
  onCancel,
}: {
  question: string;
  onContinue: () => void;
  onCancel: () => void;
}) {
  useInput((_input, key) => {
    if (key.escape || (key.ctrl && _input === "c")) onCancel();
    else if (key.return) onContinue();
  });
  return (
    <>
      <Text>{question}</Text>
      <Text dimColor>Enter to retry · Esc cancel</Text>
    </>
  );
}

function session<T>(element: (finish: (value: T) => void, cancel: () => void) => ReactElement) {
  return new Promise<T>((resolve, reject) => {
    let app: ReturnType<typeof render>;
    let settled = false;
    const unmount = (finish: () => void) => {
      if (settled) return;
      settled = true;
      app.unmount();
      void app.waitUntilExit().then(finish);
    };
    const cancel = () => {
      unmount(() => reject(new Error("Setup cancelled.")));
    };
    app = render(
      element((value) => {
        unmount(() => resolve(value));
      }, cancel),
      { exitOnCtrlC: false },
    );
  });
}

export function chooseHarness(harnesses: HarnessDetection[]): Promise<HarnessDetection> {
  return session((finish, cancel) => (
    <HarnessPicker harnesses={harnesses} onChoose={finish} onCancel={cancel} />
  ));
}

export function confirmSetup(question: string): Promise<boolean> {
  return session((finish, cancel) => (
    <Confirmation question={question} onAnswer={finish} onCancel={cancel} />
  ));
}

export function waitForSetupInput(question: string): Promise<void> {
  return session((finish, cancel) => (
    <Continue question={question} onContinue={() => finish()} onCancel={cancel} />
  ));
}
