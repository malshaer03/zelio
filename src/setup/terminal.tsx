import React, { useEffect, useState } from "react";
import { Box, render, Text, useApp, useInput } from "ink";
import type { HarnessDetection } from "../run/harnesses.js";

function Picker({
  harnesses,
  onChoose,
}: {
  harnesses: HarnessDetection[];
  onChoose: (id: string) => void;
}) {
  const [selected, setSelected] = useState(0);
  const { exit } = useApp();
  useInput((input, key) => {
    if (key.upArrow || input === "k")
      setSelected((selected + harnesses.length - 1) % harnesses.length);
    if (key.downArrow || input === "j") setSelected((selected + 1) % harnesses.length);
    if (key.return) {
      onChoose(harnesses[selected]!.id);
      exit();
    }
  });
  return (
    <Box flexDirection="column">
      <Text bold>Zelio setup</Text>
      <Text>Which harness should run the planner and agents?</Text>
      {harnesses.map((item, index) => (
        <Text key={item.id} color={index === selected ? "cyan" : undefined}>
          {index === selected ? "> " : "  "}
          {item.label}{" "}
          {item.installed ? `installed (${item.version ?? "version unknown"})` : "not installed"}
        </Text>
      ))}
    </Box>
  );
}

export async function pickHarness(harnesses: HarnessDetection[]): Promise<string> {
  let resolveChoice!: (id: string) => void;
  const choice = new Promise<string>((resolve) => {
    resolveChoice = resolve;
  });
  const app = render(<Picker harnesses={harnesses} onChoose={resolveChoice} />);
  const id = await choice;
  await app.waitUntilExit();
  return id;
}

function Readiness({ message }: { message: string }) {
  const [active, setActive] = useState(true);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setActive((value) => !value), 500);
    return () => clearInterval(timer);
  }, [active]);
  return (
    <Text>
      {active ? "◌" : "◦"} {message}
    </Text>
  );
}

export async function showReadiness(message: string, work: () => Promise<void>): Promise<void> {
  const app = render(<Readiness message={message} />);
  try {
    await work();
  } finally {
    app.unmount();
  }
}
