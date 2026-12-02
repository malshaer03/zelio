import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import type { ModelList } from "./models.js";
import { developerSandbox } from "./developer-sandbox.js";

const DEFAULT_REQUEST_MS = 30_000;

interface RpcError {
  code?: number;
  message?: string;
}

interface RpcMessage {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: RpcError;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

export type CodexNotification =
  | { method: string; params: unknown }
  | {
      method: "__exit";
      params: { code: number | null; stderr: string; spawnError?: boolean };
    };

/**
 * A small JSONL client for codex app-server. It owns framing, request ids and
 * the notification queue; the runtime owns what a notification means.
 */
export class CodexClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly sandbox: ReturnType<typeof developerSandbox>;
  private readonly pending = new Map<number, Pending>();
  private readonly queue: CodexNotification[] = [];
  private wake: (() => void) | undefined;
  private nextId = 1;
  private buffer = "";
  private stderr = "";
  private finished = false;
  readonly events: AsyncIterable<CodexNotification>;

  constructor(
    command: string,
    cwd: string,
    env: NodeJS.ProcessEnv = process.env,
    sandboxed = false,
  ) {
    const sandbox = developerSandbox(cwd, sandboxed);
    this.sandbox = sandbox;
    const launch = sandbox?.wrap(command, ["app-server"]) ?? { command, args: ["app-server"] };
    this.child = spawn(launch.command, launch.args, {
      cwd,
      detached: !!sandbox,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    this.child.once("exit", () => sandbox?.signal(this.child, "SIGKILL"));
    this.child.once("close", () => sandbox?.cleanup());
    this.events = this.iterate();

    this.child.stdin.on("error", () => {});
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-8_000);
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.read(chunk));

    this.child.on("error", (error) => {
      this.finish({
        method: "__exit",
        params: {
          code: null,
          stderr: error.message,
          spawnError: true,
        },
      });
    });

    // The last stdout chunk can arrive after 'exit'. Drain it before queueing
    // __exit so a turn/completed already written by Codex reaches the runtime.
    this.child.on("close", (code) => {
      this.finish({
        method: "__exit",
        params: { code, stderr: this.stderr.trim() },
      });
    });
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newline + 1);
      if (!line.trim()) continue;

      let message: RpcMessage;
      try {
        message = JSON.parse(line) as RpcMessage;
      } catch {
        continue;
      }

      if (message.id !== undefined && message.method) {
        // The runtime uses non-interactive approvals. A server request that
        // still arrives must not hang the turn; answer it honestly.
        this.write({
          id: message.id,
          error: { code: -32601, message: "Zelio does not handle " + message.method },
        });
        continue;
      }

      if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) {
          pending.reject(
            new Error(
              (message.error.message ?? "app-server request failed") +
                (message.error.code === undefined ? "" : " (" + message.error.code + ")"),
            ),
          );
        } else {
          pending.resolve(message.result);
        }
        continue;
      }

      if (message.method) {
        this.push({ method: message.method, params: message.params });
      }
    }
  }

  private write(message: unknown): void {
    if (this.finished) return;
    try {
      this.child.stdin.write(JSON.stringify(message) + "\n");
    } catch {
      // The exit event is the answer.
    }
  }

  private push(notification: CodexNotification): void {
    this.queue.push(notification);
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  private finish(notification: CodexNotification): void {
    if (this.finished) return;
    this.finished = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Codex app-server exited before answering"));
    }
    this.pending.clear();
    this.push(notification);
  }

  private async *iterate(): AsyncGenerator<CodexNotification> {
    for (;;) {
      if (this.queue.length === 0) {
        if (this.finished) return;
        // oxlint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
      const notification = this.queue.shift();
      if (!notification) continue;
      yield notification;
      if (notification.method === "__exit") return;
    }
  }

  request(method: string, params: unknown = {}, timeoutMs = DEFAULT_REQUEST_MS): Promise<unknown> {
    if (this.finished) return Promise.reject(new Error("Codex app-server is not running"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Codex app-server did not answer " + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: unknown = {}): void {
    this.write({ method, params });
  }

  async initialize(): Promise<void> {
    await this.request("initialize", {
      clientInfo: { name: "zelio", title: "Zelio", version: "0.1.0" },
    });
    this.notify("initialized", {});
  }

  close(): void {
    if (this.finished) return;
    try {
      this.child.stdin.end();
    } catch {
      // Already gone.
    }
  }

  kill(): void {
    if (this.finished) return;
    if (this.sandbox) this.sandbox.signal(this.child, "SIGKILL");
    else this.child.kill("SIGKILL");
  }
}

/** The model picker's Codex branch. A failed catalog is an error, never empty. */
export async function listCodexModels(command: string): Promise<ModelList> {
  const client = new CodexClient(command, process.cwd());
  try {
    await client.initialize();
    const result = (await client.request("model/list", {
      limit: 100,
      includeHidden: false,
    })) as { data?: { id?: string; isDefault?: boolean }[] };
    const models = (result.data ?? [])
      .map((model) => (typeof model.id === "string" ? model.id : ""))
      .filter(Boolean);
    const fallback = (result.data ?? []).find(
      (model) => model.isDefault === true && typeof model.id === "string" && model.id,
    );
    return { models, error: null, defaultModel: fallback?.id ?? null };
  } catch (error) {
    return {
      models: [],
      error: error instanceof Error ? error.message : "Codex model discovery failed",
    };
  } finally {
    client.close();
    client.kill();
  }
}
