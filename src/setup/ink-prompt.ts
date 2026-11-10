import React from "react";
import { render, Text, useInput } from "ink";

/** A small keyboard-driven prompt whose terminal ownership is released on completion. */
export function inkPrompt(question: string): Promise<string> {
  return new Promise((resolve) => {
    let finish!: (answer: string) => void;
    const answer = new Promise<string>((done) => (finish = done));
    function Prompt() {
      useInput((input, key) => {
        if (key.return) finish(input || "");
        else if (input.toLowerCase() === "y" || input.toLowerCase() === "n") finish(input);
        else if (key.escape || input === "q") finish("n");
      });
      return React.createElement(Text, null, `${question} (Enter/y continue, n or q cancel)`);
    }
    const instance = render(React.createElement(Prompt), { exitOnCtrlC: true });
    void answer.then((value) => {
      instance.unmount();
      resolve(value);
    });
  });
}
