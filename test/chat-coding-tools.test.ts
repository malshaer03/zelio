import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { PiPlannerSession } from "../src/orchestrator/pi-session.js";
import { CHAT_PROMPT } from "../src/orchestrator/prompt.js";

const roots: string[] = [];
function root() {
  const path = mkdtempSync(join(tmpdir(), "zelio-chat-tools-"));
  roots.push(path);
  return path;
}
afterEach(() => roots.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })));

/** A harness that records its argv and exits, like the pi-packages tests use. */
function fakePi(cwd: string): { command: string; argv: () => string } {
  const argsFile = join(cwd, "argv.txt");
  const command = join(cwd, "fake-pi");
  writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nexit 0\n`);
  chmodSync(command, 0o755);
  return { command, argv: () => readFileSync(argsFile, "utf8") };
}

async function runSession(mode: "chat" | undefined): Promise<string> {
  const cwd = root();
  const { command, argv } = fakePi(cwd);
  const session = new PiPlannerSession({
    cwd,
    systemPrompt: CHAT_PROMPT,
    prompt: "build the thing",
    id: "tools-probe",
    timeoutMs: 10_000,
    command,
    packageExtensionArgs: [],
    ...(mode ? { mode } : {}),
  });
  for await (const event of session.events) {
    if (event.type === "exit") break;
  }
  return argv();
}

describe("chat mode tools", () => {
  it("grants edit/write/bash in chat mode, and only there", async () => {
    const chatArgv = await runSession("chat");
    const toolsArg =
      chatArgv.split("\n").slice(chatArgv.split("\n").indexOf("--tools") + 1)[0] ?? "";
    expect(toolsArg).toContain("edit");
    expect(toolsArg).toContain("write");
    expect(toolsArg).toContain("bash");

    const plannerArgv = await runSession(undefined);
    const plannerTools =
      plannerArgv.split("\n").slice(plannerArgv.split("\n").indexOf("--tools") + 1)[0] ?? "";
    expect(plannerTools).not.toContain("edit");
    expect(plannerTools).not.toContain("write");
    expect(plannerTools).not.toContain("bash");
  });

  it("tells the chat agent to implement, not just discuss", () => {
    expect(CHAT_PROMPT).toContain("edit files directly");
    expect(CHAT_PROMPT).not.toContain("discuss it like a colleague");
    expect(CHAT_PROMPT).not.toContain("happens elsewhere");
  });
});
