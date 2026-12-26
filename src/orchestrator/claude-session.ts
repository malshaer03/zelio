import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { ClaudeStreamMapper, claudeArgs, userMessageLine } from "../run/claude-stream.js";
import type { AgentEvent } from "../run/types.js";
import type { PlannerFactory, PlannerRequest, PlannerSession } from "./session.js";

const KILL_GRACE_MS = 2_000;

/** Read and search only: the planner never edits files or runs a shell. */
const PLANNER_TOOLS = ["Read", "Grep", "Glob", "WebSearch", "WebFetch"];
/** Chat mode codes: the read set plus edit/write/bash. */
const CHAT_TOOLS = [...PLANNER_TOOLS, "Edit", "Write", "Bash"];

class EventQueue {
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

function imageBlocks(images: PlannerRequest["images"]): { mediaType: string; data: string }[] {
  return (images ?? []).map((image) => ({ mediaType: image.mimeType, data: image.data }));
}

export interface ClaudePlannerOptions extends PlannerRequest {
  command: string;
}

/**
 * One `claude` process for a whole planning conversation, driven over
 * stream-json. The process is ephemeral and read-only: no session is persisted,
 * and the tool list is the planner's read-and-search set.
 */
export class ClaudePlannerSession implements PlannerSession {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly queue = new EventQueue();
  private readonly mapper = new ClaudeStreamMapper();
  private readonly timer: NodeJS.Timeout;
  private finished = false;
  private wasAborted = false;
  private stderr = "";
  private killTimer: NodeJS.Timeout | undefined;
  /** A turn is running: a prompt or steer was written and it has not settled. */
  private turnActive = false;
  /** An interrupt was sent; the turn's error result is a clean stop, not a failure. */
  private interrupting = false;
  private requests = 0;
  readonly events: AsyncIterable<AgentEvent>;

  constructor(options: ClaudePlannerOptions) {
    this.events = this.queue.events;
    this.child = spawn(
      options.command,
      claudeArgs({
        model: options.model?.trim() || undefined,
        thinking: options.thinking,
        systemPrompt: options.systemPrompt,
        tools: options.noTools ? [] : options.mode === "chat" ? CHAT_TOOLS : PLANNER_TOOLS,
        persist: false,
      }),
      { cwd: options.cwd, stdio: ["pipe", "pipe", "pipe"] },
    );

    this.child.stdin.on("error", () => {});
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });

    let buffer = "";
    this.child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        for (const event of this.mapper.push(line)) this.handle(event);
      }
    });

    // `close` rather than `exit`: stdout may still hold the final result.
    this.child.on("close", (code) => {
      this.finish({
        type: "exit",
        code,
        stderr: this.stderr.trim(),
        timedOut: this.wasAborted,
      });
    });
    this.child.on("error", (error) => {
      this.finish({
        type: "exit",
        code: null,
        stderr: options.command + ": " + error.message,
        timedOut: false,
        spawnError: true,
      });
    });

    // The request timeout bounds the whole conversation, not one turn.
    this.timer = setTimeout(() => this.abort(), options.timeoutMs);
    this.turnActive = true;
    this.write(userMessageLine(options.prompt, imageBlocks(options.images)));
  }

  private handle(event: AgentEvent): void {
    if (event.type === "settled") this.turnActive = false;
    if (event.type === "exit" && this.interrupting) {
      // The interrupted turn ends with an error-flavoured result. The process
      // stays up, so this settles the turn and the conversation goes on.
      this.interrupting = false;
      this.turnActive = false;
      if (!this.finished) this.queue.push({ type: "settled" });
      return;
    }
    if (event.type === "exit") {
      // The CLI stays up awaiting stdin after an error result, so end it here.
      this.finish(event);
      this.child.kill();
      return;
    }
    if (this.finished) return;
    this.queue.push(event);
  }

  private finish(event: AgentEvent): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    clearTimeout(this.killTimer);
    this.queue.push(event);
    this.queue.finish();
  }

  private write(line: string): void {
    if (this.finished) return;
    try {
      this.child.stdin.write(line);
    } catch {
      // The process is gone; its close event is the answer.
    }
  }

  /** Claude queues a user line into the running turn. */
  steer(text: string): void {
    this.turnActive = true;
    this.write(userMessageLine(text));
  }

  /**
   * Stops the running turn with a stream-json interrupt request. The process
   * and the conversation stay alive, so a budget wrap-up prompt can follow, as
   * it does on Codex. With no turn running there is nothing to stop.
   */
  interrupt(): void {
    if (this.finished || !this.turnActive || this.interrupting) return;
    this.interrupting = true;
    this.requests += 1;
    this.write(
      JSON.stringify({
        type: "control_request",
        request_id: "zelio-interrupt-" + this.requests,
        request: { subtype: "interrupt" },
      }) + "\n",
    );
  }

  prompt(text: string): void {
    this.turnActive = true;
    this.write(userMessageLine(text));
  }

  close(): void {
    if (this.finished) return;
    try {
      this.child.stdin.end();
    } catch {
      // Already gone.
    }
  }

  abort(): void {
    if (this.finished || this.wasAborted) return;
    this.wasAborted = true;
    this.child.kill("SIGINT");
    this.killTimer = setTimeout(() => this.child.kill("SIGKILL"), KILL_GRACE_MS);
  }

  get aborted(): boolean {
    return this.wasAborted;
  }
}

export function createClaudePlanner(command: string, model?: string): PlannerFactory {
  return (request) =>
    new ClaudePlannerSession({
      ...request,
      command,
      model: request.model ?? model,
    });
}
