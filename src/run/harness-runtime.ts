import { basename } from "node:path";

import { ClaudeRuntime } from "./claude-runtime.js";
import { CODEX_INSTRUCTION_FILES, CodexRuntime } from "./codex-runtime.js";
import { PiRpcRuntime } from "./pi-rpc.js";
import type { AgentRun, AgentRuntime, AgentSpawnOptions } from "./types.js";

export interface HarnessDefaults {
  harness: string;
  model: string;
}

/**
 * The one runtime the manager holds. It picks the adapter from the effective
 * command; the manager never branches on a harness id.
 */
export class HarnessRuntime implements AgentRuntime {
  constructor(private readonly options: { timeoutMs?: number } = {}) {}

  sessionIdFromHarness(command?: string): boolean {
    return basename(command?.trim() || "") === "codex";
  }

  instructionFilesFromHarness(command?: string): readonly string[] {
    return basename(command?.trim() || "") === "codex" ? CODEX_INSTRUCTION_FILES : [];
  }

  spawn(cwd: string, prompt: string, options: AgentSpawnOptions = {}): AgentRun {
    const command = options.command?.trim() || "pi";
    if (basename(command) === "claude") {
      return new ClaudeRuntime({ command, timeoutMs: this.options.timeoutMs }).spawn(
        cwd,
        prompt,
        options,
      );
    }
    if (basename(command) === "codex") {
      return new CodexRuntime({ command, timeoutMs: this.options.timeoutMs }).spawn(
        cwd,
        prompt,
        options,
      );
    }
    return new PiRpcRuntime({ command, timeoutMs: this.options.timeoutMs }).spawn(
      cwd,
      prompt,
      options,
    );
  }
}
