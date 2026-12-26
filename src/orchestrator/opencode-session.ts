import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EventQueue } from "../run/claude-runtime.js";
import {
  OpencodeStreamMapper,
  opencodeAgentEnv,
  opencodeArgs,
  opencodeSessionId,
} from "../run/opencode-runtime.js";
import type { AgentEvent } from "../run/types.js";
import type { PlannerFactory, PlannerRequest, PlannerSession } from "./session.js";

const KILL_GRACE_MS = 2_000;
const STDERR_MAX = 4_000;

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export interface OpencodePlannerOptions extends PlannerRequest {
  command: string;
}

/**
 * A planning conversation on OpenCode. `opencode run` answers one message per
 * process, so each turn is a process on one archived session; the conversation
 * lives in that session, not in a long-lived child.
 *
 * - The planner's system prompt and read-only permissions ride on the inline
 *   `zelio` agent. An intake turn (`noTools`) denies every tool.
 * - `steer` cannot reach a running process, so the note becomes the next turn
 *   and the loop sees one settle for both, as if the turn had absorbed it.
 * - `interrupt` stops the running process. The session keeps everything up to
 *   that point, so a wrap-up prompt still continues the conversation.
 */
export class OpencodePlannerSession implements PlannerSession {
  readonly events: AsyncIterable<AgentEvent>;
  private readonly queue = new EventQueue();
  private readonly sessionId = opencodeSessionId();
  private readonly env: NodeJS.ProcessEnv;
  private readonly timer: NodeJS.Timeout;
  private readonly imageDir: string | undefined;
  private child: ChildProcessWithoutNullStreams | undefined;
  private killTimer: NodeJS.Timeout | undefined;
  private finished = false;
  private wasAborted = false;
  private interrupting = false;
  private closing = false;
  /** Notes and prompts waiting for the running turn to end. */
  private readonly pending: string[] = [];
  /** Whether the pending text is a steer, which shares the running turn's settle. */
  private steered = false;

  constructor(private readonly options: OpencodePlannerOptions) {
    this.events = this.queue.events;
    this.env = {
      ...process.env,
      ...opencodeAgentEnv({
        systemPrompt: options.systemPrompt,
        access: options.noTools ? "none" : options.mode === "chat" ? "write" : "read",
        inherited: process.env.OPENCODE_CONFIG_CONTENT,
      }),
    };
    const files: string[] = [];
    if (options.images && options.images.length > 0) {
      this.imageDir = mkdtempSync(join(tmpdir(), "zelio-opencode-images-"));
      options.images.forEach((image, index) => {
        const file = join(
          this.imageDir!,
          `image-${index + 1}.${EXTENSIONS[image.mimeType] ?? "png"}`,
        );
        writeFileSync(file, Buffer.from(image.data, "base64"));
        files.push(file);
      });
    }
    // The request timeout bounds the whole conversation, not one turn.
    this.timer = setTimeout(() => this.abort(), options.timeoutMs);
    this.runTurn(options.prompt, files);
  }

  /** A turn's process is running: spawned and not yet closed. */
  private turnActive = false;

  private runTurn(message: string, files: readonly string[] = []): void {
    if (this.finished) return;
    const mapper = new OpencodeStreamMapper();
    let buffer = "";
    let stderr = "";
    const turn = spawn(
      this.options.command,
      opencodeArgs({
        sessionId: this.sessionId,
        model: this.options.model?.trim() || undefined,
        message,
        files,
        archived: true,
      }),
      { cwd: this.options.cwd, stdio: ["pipe", "pipe", "pipe"], env: this.env },
    );
    this.child = turn;
    this.turnActive = true;

    turn.stdin.on("error", () => undefined);
    turn.stdin.end();
    turn.stdout.setEncoding("utf8");
    turn.stderr.setEncoding("utf8");
    turn.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_MAX);
    });
    const handleLine = (line: string): void => {
      for (const event of mapper.push(line)) if (!this.finished) this.queue.push(event);
    };
    turn.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        handleLine(buffer.slice(0, newline).replace(/\r$/, ""));
        buffer = buffer.slice(newline + 1);
      }
    });
    turn.on("error", (error) => {
      this.finish({
        type: "exit",
        code: null,
        stderr: this.options.command + ": " + error.message,
        timedOut: false,
        spawnError: turn.pid === undefined,
      });
    });
    // `close` rather than `exit`: stdout may still hold the last lines.
    turn.on("close", (code) => {
      this.turnActive = false;
      clearTimeout(this.killTimer);
      if (this.finished) return;
      if (buffer.trim() !== "") handleLine(buffer);
      if (this.wasAborted) {
        this.finish({ type: "exit", code, stderr: stderr.trim(), timedOut: true });
        return;
      }
      if (this.interrupting) {
        // A stopped turn is a clean settle; the session keeps what it said.
        this.interrupting = false;
        this.turnEnded();
        return;
      }
      if (code !== 0 || mapper.errors.length > 0) {
        const reason = [...mapper.errors, stderr.trim()].filter(Boolean).join("\n");
        this.finish({ type: "exit", code: code || 1, stderr: reason, timedOut: false });
        return;
      }
      this.turnEnded();
    });
  }

  /** A turn's process ended cleanly: start what waited on it, or settle. */
  private turnEnded(): void {
    if (this.pending.length > 0) {
      const steered = this.steered;
      this.steered = false;
      const next = this.pending.splice(0).join("\n\n");
      // A steer shares this turn's settle; a queued prompt is a turn of its own.
      if (!steered) this.queue.push({ type: "settled" });
      this.runTurn(next);
      return;
    }
    this.queue.push({ type: "settled" });
    if (this.closing) this.finish({ type: "exit", code: 0, stderr: "", timedOut: false });
  }

  private finish(event: AgentEvent): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    clearTimeout(this.killTimer);
    if (this.imageDir) rmSync(this.imageDir, { recursive: true, force: true });
    this.queue.push(event);
    this.queue.finish();
  }

  private stopChild(): void {
    const current = this.child;
    if (!current || current.exitCode !== null) return;
    current.kill("SIGINT");
    this.killTimer = setTimeout(() => current.kill("SIGKILL"), KILL_GRACE_MS);
  }

  steer(text: string): void {
    if (this.finished || !text.trim()) return;
    if (!this.turnActive) {
      this.runTurn(text);
      return;
    }
    if (this.pending.length === 0) this.steered = true;
    this.pending.push(text);
  }

  interrupt(): void {
    if (this.finished || !this.turnActive || this.interrupting) return;
    this.interrupting = true;
    // What was queued for the stopped turn goes with it.
    this.pending.splice(0);
    this.steered = false;
    this.stopChild();
  }

  prompt(text: string): void {
    if (this.finished) return;
    if (this.turnActive) {
      this.pending.push(text);
      return;
    }
    this.runTurn(text);
  }

  close(): void {
    if (this.finished) return;
    this.closing = true;
    if (!this.turnActive && this.pending.length === 0) {
      this.finish({ type: "exit", code: 0, stderr: "", timedOut: false });
    }
  }

  abort(): void {
    if (this.finished || this.wasAborted) return;
    this.wasAborted = true;
    if (this.turnActive) this.stopChild();
    else this.finish({ type: "exit", code: null, stderr: "", timedOut: true });
  }

  get aborted(): boolean {
    return this.wasAborted;
  }
}

export function createOpencodePlanner(command: string, model?: string): PlannerFactory {
  return (request) =>
    new OpencodePlannerSession({
      ...request,
      command,
      model: request.model ?? model,
    });
}
