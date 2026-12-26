import { basename } from "node:path";

import { CodexClient, type CodexNotification } from "../run/codex-client.js";
import { codexPlannerConfig } from "../run/codex-planner-config.js";
import { createClaudePlanner } from "./claude-session.js";
import { createOpencodePlanner } from "./opencode-session.js";
import { PiPlannerSession } from "./pi-session.js";
import type { PlannerFactory, PlannerRequest, PlannerSession } from "./session.js";
import type { AgentEvent } from "../run/types.js";

const KILL_GRACE_MS = 2_000;

const CODEX_NOTE =
  "On Codex you have a read-only shell and a native web_search. Use web_search for " +
  "discovery and a read-only shell curl for a public page. There is no explore tool. " +
  "Zelio's role and read-only rules win over unrelated global guidance.";
const CODEX_CHAT_NOTE =
  "On Codex in chat mode you can edit workspace files and run shell commands. " +
  "Make the change yourself, verify it, then report. There is no explore tool.";
const CODEX_NO_TOOLS_NOTE =
  "This turn has no shell, web search, MCP servers, apps, plugins, image viewer, or multi-agent tools. Answer without tools.";

interface Item {
  id?: string;
  type?: string;
  command?: string;
  changes?: { path?: string }[];
  query?: string;
  tool?: string;
  arguments?: unknown;
  text?: string;
  status?: string;
  error?: { message?: string } | string | null;
}

const clip = (value: string, max: number): string => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
};

function effort(level: PlannerRequest["thinking"]): string | undefined {
  if (!level) return undefined;
  if (level === "off" || level === "minimal" || level === "low") return "low";
  return level;
}

function labelFor(item: Item): string {
  if (item.type === "commandExecution") {
    return item.command ? "Running " + clip(item.command, 44) : "Running a command";
  }
  if (item.type === "fileChange") {
    const path = item.changes?.find((change) => change.path)?.path;
    return path ? "Editing " + clip(path, 46) : "Editing files";
  }
  if (item.type === "webSearch") {
    return item.query
      ? "Searching the web for “" + clip(item.query, 32) + "”"
      : "Searching the web";
  }
  if (item.type === "mcpToolCall")
    return item.tool ? "Using " + clip(item.tool, 40) : "Using a tool";
  return item.type ? clip(item.type, 40) : "Working";
}

function toolName(item: Item): string {
  if (item.type === "commandExecution") return "bash";
  if (item.type === "fileChange") return "edit";
  if (item.type === "webSearch") return "web_search";
  return item.tool ?? item.type ?? "tool";
}

function toolArgs(item: Item): unknown {
  if (item.type === "commandExecution") return { command: item.command ?? "" };
  if (item.type === "fileChange") {
    return { path: item.changes?.find((change) => change.path)?.path ?? "" };
  }
  if (item.type === "webSearch") return { query: item.query ?? "" };
  if (item.type === "mcpToolCall") return item.arguments ?? {};
  return {};
}

function isTool(item: Item): boolean {
  return (
    item.type === "commandExecution" ||
    item.type === "fileChange" ||
    item.type === "webSearch" ||
    item.type === "mcpToolCall"
  );
}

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

interface CodexPlannerOptions extends PlannerRequest {
  command: string;
}

/**
 * Codex over app-server for one planning conversation. The thread is
 * ephemeral: a plan is a single turn, and the planner never writes history to
 * the person's Codex home.
 */
export class CodexPlannerSession implements PlannerSession {
  private readonly client: CodexClient;
  private readonly options: CodexPlannerOptions;
  private readonly queue = new EventQueue();
  private readonly textDeltas = new Set<string>();
  private threadId: string | null = null;
  private turnId: string | null = null;
  private finished = false;
  private wasAborted = false;
  private killTimer: NodeJS.Timeout | undefined;
  readonly events: AsyncIterable<AgentEvent>;

  constructor(options: CodexPlannerOptions) {
    this.options = options;
    this.client = new CodexClient(options.command, options.cwd);
    this.events = this.queue.events;
    void this.run(options);
  }

  private async run(options: CodexPlannerOptions): Promise<void> {
    try {
      await this.client.initialize();
      const config = await codexPlannerConfig(this.client, options.cwd, {
        noTools: options.noTools,
      });
      const thread = (await this.client.request("thread/start", {
        ephemeral: true,
        cwd: options.cwd,
        baseInstructions:
          options.systemPrompt +
          "\n\n" +
          (options.noTools
            ? CODEX_NO_TOOLS_NOTE
            : options.mode === "chat"
              ? CODEX_CHAT_NOTE
              : CODEX_NOTE),
        model: options.model?.trim() || undefined,
        sandbox: options.mode === "chat" ? "workspace-write" : "read-only",
        approvalPolicy: "never",
        config,
      })) as { thread?: { id?: string } };
      this.threadId = thread.thread?.id ?? null;
      if (!this.threadId) throw new Error("Codex did not return a planner thread id");
      await this.startTurn(options.prompt, true);

      for await (const notification of this.client.events) {
        if (notification.method === "__exit") {
          const exit = notification.params as {
            code: number | null;
            stderr: string;
            spawnError?: boolean;
          };
          this.finish({
            type: "exit",
            code: exit.code,
            stderr: exit.stderr,
            timedOut: false,
            spawnError: exit.spawnError,
          });
          return;
        }
        if (notification.method === "turn/completed") {
          const params = notification.params as {
            turn?: { status?: string; error?: { message?: string } | null };
          };
          const status = params.turn?.status;
          if (status === "completed" || status === "interrupted") {
            if (this.wasAborted) {
              this.finish({ type: "exit", code: null, stderr: "", timedOut: true });
            } else {
              this.queue.push({ type: "settled" });
            }
          } else {
            this.finish({
              type: "exit",
              code: 1,
              stderr: params.turn?.error?.message ?? "Codex planner turn failed",
              timedOut: false,
            });
          }
          continue;
        }
        this.handle(notification);
      }
    } catch (error) {
      this.finish({
        type: "exit",
        code: null,
        stderr: error instanceof Error ? error.message : "Codex planner failed to start",
        timedOut: false,
        spawnError: true,
      });
      this.client.kill();
    }
  }

  private async startTurn(
    text: string,
    includeImages: boolean,
    thinking = this.options.thinking,
  ): Promise<void> {
    if (!this.threadId) throw new Error("Codex planner has no thread");
    const input: unknown[] = [{ type: "text", text }];
    for (const image of includeImages ? (this.options.images ?? []) : []) {
      input.push({
        type: "image",
        url: "data:" + image.mimeType + ";base64," + image.data,
      });
    }

    const started = (await this.client.request("turn/start", {
      threadId: this.threadId,
      input,
      model: this.options.model?.trim() || undefined,
      effort: effort(thinking),
      sandboxPolicy:
        this.options.mode === "chat"
          ? { type: "workspaceWrite", networkAccess: true }
          : { type: "readOnly", networkAccess: true },
    })) as { turn?: { id?: string } };
    this.turnId = started.turn?.id ?? null;
  }

  private handle(notification: CodexNotification): void {
    if (notification.method === "error") {
      const params = notification.params as { error?: { message?: string }; willRetry?: boolean };
      if (params.willRetry) return;
      this.finish({
        type: "exit",
        code: 1,
        stderr: params.error?.message ?? "Codex planner reported an error",
        timedOut: false,
      });
      this.client.kill();
      return;
    }

    if (notification.method === "item/agentMessage/delta") {
      const params = notification.params as { itemId?: string; delta?: string };
      if (params.itemId) this.textDeltas.add(params.itemId);
      if (params.delta) this.queue.push({ type: "text", text: params.delta });
      return;
    }

    if (notification.method !== "item/started" && notification.method !== "item/completed") {
      return;
    }

    const item = (notification.params as { item?: Item }).item;
    if (!item) return;

    if (notification.method === "item/started" && isTool(item)) {
      this.queue.push({
        type: "tool_start",
        tool: toolName(item),
        args: toolArgs(item),
        label: labelFor(item),
      });
      return;
    }

    if (notification.method === "item/completed" && isTool(item)) {
      const failed = item.status === "failed" || Boolean(item.error);
      this.queue.push({ type: "tool_end", tool: toolName(item), isError: failed });
      return;
    }

    if (item.type === "agentMessage" && item.id && item.text && !this.textDeltas.has(item.id)) {
      this.queue.push({ type: "text", text: item.text });
    }
  }

  private finish(event: AgentEvent): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.killTimer);
    this.queue.push(event);
    this.queue.finish();
  }

  steer(text: string): void {
    if (!this.threadId || !this.turnId || this.finished) return;
    void this.client
      .request("turn/steer", {
        threadId: this.threadId,
        expectedTurnId: this.turnId,
        input: [{ type: "text", text }],
      })
      .catch(() => {});
  }

  interrupt(): void {
    if (!this.threadId || !this.turnId || this.finished) return;
    void this.client
      .request("turn/interrupt", { threadId: this.threadId, turnId: this.turnId })
      .catch(() => {});
  }

  prompt(text: string): void {
    if (!this.threadId || this.finished) return;
    void this.startTurn(text, false, "low").catch((error: unknown) => {
      this.finish({
        type: "exit",
        code: null,
        stderr: error instanceof Error ? error.message : "Codex wrap-up failed",
        timedOut: false,
      });
    });
  }

  close(): void {
    if (this.finished) return;
    this.client.close();
  }

  abort(): void {
    if (this.finished || this.wasAborted) return;
    this.wasAborted = true;
    this.interrupt();
    this.killTimer = setTimeout(() => this.client.kill(), KILL_GRACE_MS);
  }

  get aborted(): boolean {
    return this.wasAborted;
  }
}

export function createCodexPlanner(command: string, model?: string): PlannerFactory {
  return (request) =>
    new CodexPlannerSession({
      ...request,
      command,
      model: request.model ?? model,
    });
}

export function createPlanner(command: string, model?: string): PlannerFactory {
  if (basename(command) === "codex") return createCodexPlanner(command, model);
  if (basename(command) === "claude") return createClaudePlanner(command, model);
  if (basename(command) === "opencode") return createOpencodePlanner(command, model);
  return (request) =>
    new PiPlannerSession({
      ...request,
      command,
      model: request.model ?? model,
    });
}
