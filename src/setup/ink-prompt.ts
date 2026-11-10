import React from "react";
import { render, Text, useInput } from "ink";

/** Interactive setup menu. Ink is unmounted before the promise settles. */
export function inkPrompt(question: string): Promise<string> {
  return new Promise((resolve) => {
    let finish!: (answer: string) => void;
    const answer = new Promise<string>((done) => (finish = done));
    function Prompt() {
      const [selected, setSelected] = React.useState(0);
      useInput((input, key) => {
        if (key.upArrow || input === "k") setSelected((value) => (value + 3) % 4);
        else if (key.downArrow || input === "j") setSelected((value) => (value + 1) % 4);
        else if (key.escape || input === "q") finish("cancel");
        else if (key.return) finish(["install", "recheck", "continue", "cancel"][selected]!);
        else if (input === "i") finish("install");
        else if (input === "r") finish("recheck");
        else if (input === "c") finish("continue");
      });
      return React.createElement(
        React.Fragment,
        null,
        React.createElement(Text, null, question),
        ...(["Install pi", "Recheck provider connections", "Continue", "Cancel"] as const).map(
          (item, index) =>
            React.createElement(
              Text,
              { key: item, color: selected === index ? "cyan" : undefined },
              `${selected === index ? ">" : " "} ${item}`,
            ),
        ),
      );
    }
    const instance = render(React.createElement(Prompt), { exitOnCtrlC: true });
    void answer.then((value) => {
      instance.unmount();
      resolve(value);
    });
  });
}
