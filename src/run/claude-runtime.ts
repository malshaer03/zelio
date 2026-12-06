import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { developerSandbox } from "./developer-sandbox.js";

import {
  ClaudeStreamMapper,
  claudeArgs,
  claudeToolNames,
  userMessageLine,
} from "./claude-stream.js";
import { DEVELOPER_TOOLS } from "./pi-rpc.js";
import { CODING_AGENT_PROMPT } from "./prompt.js";
import type { AgentEvent, AgentRun, AgentRuntime, AgentSpawnOptions } from "./types.js";

/** A read-only job's whole budget; for a developer, how long one turn may stay silent. */
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const KILL_GRACE_MS = 2_000;
const STDERR_MAX = 4_000;
const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"] as const;
const WRITE_TOOLS = new Set(["bash", "edit", "write"]);

interface ClaudeRuntimeOptions {
  command?: string;
  timeoutMs?: number;
  configDir?: string;
}

/**
 * Whether a claude session transcript already exists under the config dir. The
 * CLI refuses `--session-id` for an existing id and `--resume` for a missing one,
 * so this decides which flag a run gets.
 */
export function claudeSessionExists(id: string, configDir: string): boolean {
  if (id === "" || /[\\/]/.test(id)) return false;
  try {
    const projects = join(configDir, "projects");
    return readdirSync(projects).some((dir) => existsSync(join(projects, dir, `${id}.jsonl`)));
  } catch {
    return false;
  }
}

export class EventQueue {
  private readonly items: AgentEvent[] = [];
  private wake: (() => void) | undefined;
  private done = false;

  readonly events: AsyncIterable<AgentEvent> = this.iterate();

  push(event: AgentEvent): void {
    this.items.push(event);
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  finish(): void {
    this.done = true;
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  private async *iterate(): AsyncGenerator<AgentEvent> {
    for (;;) {
      if (this.items.length === 0) {
        if (this.done) return;
        // oxlint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
      const event = this.items.shift();
      if (!event) continue;
      yield event;
      if (event.type === "exit") return;
    }
  }
}

/**
 * Claude Code over stream-json. One process per ticket run; the prompt and any
 * follow-up turns go in on stdin, and the stream-json output is mapped to the
 * board's events. `shellGuard` and `reporting` are not supported on this
 * harness: the board runs its own gate, as it does for codex.
 */
export class ClaudeRuntime implements AgentRuntime {
  private readonly command: string;
  private readonly fixedCommand: string | undefined;
  private readonly timeoutMs: number;
  private readonly configDir: string;

  constructor(options: ClaudeRuntimeOptions = {}) {
    this.command = options.command?.trim() || "claude";
    this.fixedCommand = options.command?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.configDir =
      options.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  }

  spawn(cwd: string, prompt: string, options: AgentSpawnOptions = {}): AgentRun {
    const queue = new EventQueue();
    const base: readonly string[] =
      options.tools ?? (options.readOnly ? READ_ONLY_TOOLS : DEVELOPER_TOOLS);
    const tools = options.readOnly ? base.filter((tool) => !WRITE_TOOLS.has(tool)) : base;
    const sessionId = options.sessionId?.trim() || undefined;
    const args = claudeArgs({
      model: options.model?.trim() || undefined,
      thinking: options.thinking,
      sessionId,
      resume: sessionId !== undefined && claudeSessionExists(sessionId, this.configDir),
      systemPrompt: options.systemPrompt ?? CODING_AGENT_PROMPT,
      tools: claudeToolNames(tools),
      persist: sessionId !== undefined,
    });
    const command = this.fixedCommand || options.command?.trim() || this.command;
    const mapper = new ClaudeStreamMapper();

    let aborted = false;
    let finished = false;
    let timedOut = false;
    let inputEnded = false;
    let stdoutBuffer = "";
    let stderr = "";
    let killTimer: NodeJS.Timeout | undefined;
    let timer: NodeJS.Timeout | undefined;

    const sandbox = developerSandbox(cwd, options.shellGuard === true);
    const launch = sandbox?.wrap(command, args) ?? { command, args };
    const child = spawn(launch.command, launch.args, {
      cwd,
      detached: !!sandbox,
      stdio: "pipe",
      env: { ...process.env, ...options.env },
    });
    child.once("exit", () => sandbox?.signal(child, "SIGKILL"));
    child.once("close", () => sandbox?.cleanup());

    const finish = (event: AgentEvent): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      timer = undefined;
      queue.push(event);
      queue.finish();
    };

    const endInput = (): void => {
      if (inputEnded) return;
      inputEnded = true;
      child.stdin.end();
      // A child that ignores a closed stdin must not outlive the run until the
      // 30-minute timeout; close() clears this when it exits on its own.
      killTimer ??= setTimeout(() => {
        if (sandbox) sandbox.signal(child, "SIGKILL");
        else child.kill("SIGKILL");
      }, KILL_GRACE_MS);
    };

    // SIGINT first; SIGKILL only if the child is still alive after the grace.
    const terminate = (): void => {
      endInput();
      if (sandbox) sandbox.signal(child, "SIGINT");
      else child.kill("SIGINT");
    };

    const interrupt = (): void => {
      terminate();
      finish({ type: "exit", code: null, stderr: "", timedOut, spawnError: false });
    };

    // Read-only jobs keep one wall-clock budget. A developer times out only when
    // its active turn goes silent: the clock stops while the board runs its
    // checks between turns, and the next prompt starts it again.
    const startClock = (): void => {
      if (finished || (options.readOnly && timer)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        aborted = true;
        interrupt();
      }, this.timeoutMs);
    };
    const pauseClock = (): void => {
      if (options.readOnly) return;
      clearTimeout(timer);
      timer = undefined;
    };
    startClock();

    const writeLine = (line: string): boolean => {
      if (inputEnded || !child.stdin.writable) return false;
      child.stdin.write(line);
      return true;
    };

    const sendUser = (text: string): boolean => {
      if (!writeLine(userMessageLine(text))) return false;
      startClock();
      return true;
    };

    const onSettled = (): void => {
      const next = options.continuationPrompt;
      if (!next) {
        endInput();
        return;
      }
      void Promise.resolve()
        .then(() => next())
        .catch(() => undefined)
        .then((answer) => {
          if (finished || aborted) return;
          if (typeof answer === "string" && answer.trim() !== "") {
            sendUser(answer);
          } else {
            endInput();
          }
        });
    };

    const handleLine = (line: string): void => {
      if (!options.readOnly) timer?.refresh();
      for (const event of mapper.push(line)) {
        if (finished) return;
        if (event.type === "exit") {
          terminate();
          finish({
            type: "exit",
            code: event.code,
            stderr: event.stderr,
            timedOut,
            spawnError: false,
          });
          return;
        }
        queue.push(event);
        if (event.type === "settled") {
          pauseClock();
          onSettled();
        }
      }
    };

    child.stdin.on("error", () => undefined);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      let newline = stdoutBuffer.indexOf("\n");
      while (newline !== -1) {
        const line = stdoutBuffer.slice(0, newline);
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        handleLine(line);
        if (finished) return;
        newline = stdoutBuffer.indexOf("\n");
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_MAX);
    });

    child.on("error", (error) => {
      finish({
        type: "exit",
        code: null,
        stderr: error.message,
        timedOut,
        spawnError: child.pid === undefined,
      });
    });

    child.on("close", (code) => {
      clearTimeout(killTimer);
      if (!finished && stdoutBuffer.trim() !== "") handleLine(stdoutBuffer);
      stdoutBuffer = "";
      finish({ type: "exit", code, stderr: stderr.trim(), timedOut, spawnError: false });
    });

    sendUser(prompt);

    return {
      events: queue.events,
      get aborted() {
        return aborted;
      },
      abort: () => {
        if (finished || aborted) return;
        aborted = true;
        interrupt();
      },
      sendMessage: async (text: string) => {
        if (finished || aborted || !text.trim()) return false;
        return sendUser(text);
      },
    };
  }
}
