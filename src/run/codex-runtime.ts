import { CodexClient, type CodexNotification } from "./codex-client.js";
import { CODING_AGENT_PROMPT, TOOL_READING_RULE } from "./prompt.js";
import type { ThinkingLevel } from "./thinking.js";
import type { AgentEvent, AgentRun, AgentRuntime, AgentSpawnOptions } from "./types.js";

const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const KILL_GRACE_MS = 2_000;

/**
 * Codex has a shell and apply_patch, not Pi's read/grep tools. Told to avoid
 * `cat`, `sed` and shell grep with nothing in their place, it reads files
 * through `python3 -c 'Path(...).read_text()'` one-liners instead: slower,
 * unbounded, and unreadable in the run's trace. This is its reading rule.
 */
export const CODEX_READING_RULE =
  "Read a file with `sed -n 'START,ENDp' <path>` (or `nl -ba <path> | sed -n 'START,ENDp'` for line numbers), in bounded ranges; search with `rg -n <pattern> <paths>`; list files with `rg --files`; edit with apply_patch. Never read files through python, node or a whole-file `cat`.";

const CODEX_TOOLS_NOTE = `## Codex tools
This session has a shell and apply_patch, not separate read, search or edit tools. References to Pi-specific tools or batching apply only when those tools are available; they do not prevent you from inspecting, editing, verifying, and reporting this ticket.`;

/**
 * The developer instructions Codex receives: the board's prompt with the Pi
 * reading rule swapped for Codex's, then the Codex tools note. A stored prompt
 * from an earlier run carries the old sentence too, so the swap happens here,
 * at spawn. A prompt without that sentence (a scout's, a custom job's) gets the
 * rule in the note instead, so every Codex run is told how to read.
 */
export function codexInstructions(systemPrompt: string): string {
  if (systemPrompt.includes(TOOL_READING_RULE)) {
    return `${systemPrompt.replaceAll(TOOL_READING_RULE, CODEX_READING_RULE)}\n\n${CODEX_TOOLS_NOTE}`;
  }
  return `${systemPrompt}\n\n${CODEX_TOOLS_NOTE} ${CODEX_READING_RULE}`;
}

/**
 * Codex adds the working directory's AGENTS.md to every thread on its own, as a
 * message of its own. A board that also pastes it into the developer
 * instructions sends the same file twice on every request.
 */
export const CODEX_INSTRUCTION_FILES = ["AGENTS.md"] as const;

interface CodexRuntimeOptions {
  command?: string;
  timeoutMs?: number;
}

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
  exitCode?: number | null;
  aggregatedOutput?: string | null;
  error?: { message?: string } | string | null;
}

interface TokenBreakdown {
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  outputTokens?: number;
}

/** Where this run's token count starts, and a fallback sum when no total is sent. */
interface TokenLedger {
  base: { input: number; output: number } | null;
  summed: { input: number; output: number };
}

/**
 * This run's tokens, from Codex's thread usage. `total` is the whole thread's,
 * so a resumed thread already carries earlier runs: the run's share is the
 * total now minus the total before its first request. `cachedInputTokens` and
 * `cacheWriteInputTokens` are parts of `inputTokens` (Codex's `totalTokens` is
 * input plus output), so they are not added again. Without a total, each
 * update's `last` is one request and they are summed.
 */
export function runUsage(
  ledger: TokenLedger,
  total: TokenBreakdown | undefined,
  last: TokenBreakdown | undefined,
): { input: number; output: number } | null {
  const of = (tokens: TokenBreakdown | undefined) => ({
    input: tokens?.inputTokens ?? 0,
    output: tokens?.outputTokens ?? 0,
  });
  if (total) {
    const now = of(total);
    if (!ledger.base) {
      const first = of(last);
      ledger.base = {
        input: Math.max(0, now.input - first.input),
        output: Math.max(0, now.output - first.output),
      };
    }
    return {
      input: Math.max(0, now.input - ledger.base.input),
      output: Math.max(0, now.output - ledger.base.output),
    };
  }
  if (!last) return null;
  const one = of(last);
  ledger.summed = {
    input: ledger.summed.input + one.input,
    output: ledger.summed.output + one.output,
  };
  return { ...ledger.summed };
}

const clip = (value: string, max: number): string => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
};

function effort(level: ThinkingLevel | undefined): string | undefined {
  if (!level) return undefined;
  if (level === "off" || level === "minimal" || level === "low") return "low";
  return level;
}

function labelFor(item: Item): string {
  switch (item.type) {
    case "commandExecution":
      return item.command ? "Running " + clip(item.command, 44) : "Running a command";
    case "fileChange": {
      const path = item.changes?.find((change) => change.path)?.path;
      return path ? "Editing " + clip(path, 46) : "Editing files";
    }
    case "webSearch":
      return item.query
        ? "Searching the web for “" + clip(item.query, 32) + "”"
        : "Searching the web";
    case "mcpToolCall":
      return item.tool ? "Using " + clip(item.tool, 40) : "Using a tool";
    default:
      return item.type ? clip(item.type, 40) : "Working";
  }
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

function isToolItem(item: Item): boolean {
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

/**
 * Codex over app-server. One process per ticket run and one thread; a turn that
 * completes is followed by another on the same thread when the board's
 * continuation prompt asks for one. The board sees the same normalized events
 * as pi.
 */
export class CodexRuntime implements AgentRuntime {
  private readonly command: string;
  private readonly fixedCommand: string | undefined;
  private readonly timeoutMs: number;

  constructor(options: CodexRuntimeOptions = {}) {
    this.command = options.command?.trim() || process.env.ZELIO_HARNESS?.trim() || "codex";
    this.fixedCommand = options.command?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  sessionIdFromHarness(): boolean {
    return true;
  }

  instructionFilesFromHarness(): readonly string[] {
    return CODEX_INSTRUCTION_FILES;
  }

  spawn(cwd: string, prompt: string, options: AgentSpawnOptions = {}): AgentRun {
    const queue = new EventQueue();
    const client = new CodexClient(
      this.fixedCommand || options.command?.trim() || this.command,
      cwd,
      options.env ? { ...process.env, ...options.env } : process.env,
    );
    let threadId: string | null = options.sessionId?.trim() || null;
    let turnId: string | null = null;
    let aborted = false;
    let finished = false;
    let timedOut = false;
    let usage: { input: number; output: number } | null = null;
    let reported = { input: 0, output: 0 };
    let killTimer: NodeJS.Timeout | undefined;
    /** The board's answer to "keep going?"; a throw or blank means no. */
    const continuation = async (): Promise<string | undefined> => {
      if (!options.continuationPrompt) return undefined;
      try {
        const answer = await options.continuationPrompt();
        return typeof answer === "string" && answer.trim() !== "" ? answer : undefined;
      } catch {
        return undefined;
      }
    };
    const textDeltas = new Set<string>();
    const tokens: TokenLedger = { base: null, summed: { input: 0, output: 0 } };

    const finish = (event: AgentEvent): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      queue.push(event);
      queue.finish();
    };

    const clearKillTimer = (): void => {
      clearTimeout(killTimer);
      killTimer = undefined;
    };

    const stopProcess = (): void => {
      client.close();
      killTimer = setTimeout(() => client.kill(), KILL_GRACE_MS);
    };

    const abortedExit = (): void => {
      if (threadId && turnId) {
        void client.request("turn/interrupt", { threadId, turnId }).catch(() => {});
      }
      stopProcess();
      finish({ type: "exit", code: null, stderr: "", timedOut, spawnError: false });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      aborted = true;
      abortedExit();
    }, this.timeoutMs);

    const run = async (): Promise<void> => {
      try {
        await client.initialize();
        const instructions = codexInstructions(options.systemPrompt ?? CODING_AGENT_PROMPT);
        const sandbox = options.readOnly ? "read-only" : "danger-full-access";
        const thread = (
          threadId
            ? await client.request("thread/resume", {
                threadId,
                cwd,
                developerInstructions: instructions,
                model: options.model?.trim() || undefined,
                sandbox,
                approvalPolicy: "never",
              })
            : await client.request("thread/start", {
                ephemeral: false,
                cwd,
                developerInstructions: instructions,
                model: options.model?.trim() || undefined,
                sandbox,
                approvalPolicy: "never",
              })
        ) as { thread?: { id?: string } };

        threadId = thread.thread?.id ?? threadId;
        if (!threadId) throw new Error("Codex did not return a thread id");
        queue.push({ type: "session", id: threadId });

        const started = (await client.request("turn/start", {
          threadId,
          input: [{ type: "text", text: prompt }],
          model: options.model?.trim() || undefined,
          effort: effort(options.thinking),
          sandboxPolicy: options.readOnly
            ? { type: "readOnly", networkAccess: true }
            : { type: "dangerFullAccess" },
        })) as { turn?: { id?: string } };
        turnId = started.turn?.id ?? null;

        for await (const notification of client.events) {
          if (notification.method === "__exit") {
            clearKillTimer();
            const exit = notification.params as {
              code: number | null;
              stderr: string;
              spawnError?: boolean;
            };
            finish({
              type: "exit",
              code: exit.code,
              stderr: exit.stderr,
              timedOut,
              spawnError: exit.spawnError,
            });
            return;
          }
          if (notification.method === "turn/completed") {
            const params = notification.params as {
              turn?: { status?: string; error?: { message?: string } | null };
            };
            const status = params.turn?.status;
            if (status === "completed") {
              // `usage` is the run's running total and the board sums what it is
              // told, so each settled turn reports only what is new since the last.
              if (usage) {
                const input = usage.input - reported.input;
                const output = usage.output - reported.output;
                if (input > 0 || output > 0) {
                  queue.push({ type: "usage", input, output, cost: null });
                  reported = { ...usage };
                }
              }
              queue.push({ type: "settled" });
              // A completed turn is the model choosing to stop talking, which it
              // also does to narrate a plan it has not carried out. Pi and Claude
              // are asked whether to keep going in the same session; without
              // that, one progress update ended the run and the retry started a
              // fresh thread that read the same files and stopped the same way.
              const next = options.readOnly ? undefined : await continuation();
              if (next && !finished && !aborted && !timedOut) {
                turnId = null;
                try {
                  const resumed = (await client.request("turn/start", {
                    threadId,
                    input: [{ type: "text", text: next }],
                    model: options.model?.trim() || undefined,
                    effort: effort(options.thinking),
                    sandboxPolicy: { type: "dangerFullAccess" },
                  })) as { turn?: { id?: string } };
                  turnId = resumed.turn?.id ?? null;
                } catch {
                  // The work so far is already settled; a refused follow-up ends
                  // the run the way a plain completed turn always has.
                  stopProcess();
                }
              } else {
                stopProcess();
              }
            } else if (status === "interrupted") {
              stopProcess();
              finish({ type: "exit", code: null, stderr: "", timedOut: false });
            } else {
              stopProcess();
              finish({
                type: "exit",
                code: 1,
                stderr: params.turn?.error?.message ?? "Codex turn failed",
                timedOut: false,
              });
            }
            continue;
          }
          this.handle(notification, {
            queue,
            textDeltas,
            setUsage: (next) => {
              usage = next;
            },
            tokens,
            finish,
            stopProcess,
          });
        }
      } catch (error) {
        stopProcess();
        finish({
          type: "exit",
          code: null,
          stderr: error instanceof Error ? error.message : "Codex failed to start",
          timedOut,
          spawnError: true,
        });
      }
    };

    void run();

    return {
      events: queue.events,
      get aborted() {
        return aborted;
      },
      abort: () => {
        if (finished || aborted) return;
        aborted = true;
        abortedExit();
      },
      sendMessage: async (text: string) => {
        if (finished || aborted || !threadId || !turnId || !text.trim()) return false;
        try {
          await client.request("turn/steer", {
            threadId,
            expectedTurnId: turnId,
            input: [{ type: "text", text }],
          });
          return true;
        } catch {
          return false;
        }
      },
    };
  }

  private handle(
    notification: CodexNotification,
    context: {
      queue: EventQueue;
      textDeltas: Set<string>;
      setUsage: (usage: { input: number; output: number } | null) => void;
      tokens: TokenLedger;
      finish: (event: AgentEvent) => void;
      stopProcess: () => void;
    },
  ): void {
    if (notification.method === "error") {
      const params = notification.params as { error?: { message?: string }; willRetry?: boolean };
      if (params.willRetry) return;
      context.stopProcess();
      context.finish({
        type: "exit",
        code: 1,
        stderr: params.error?.message ?? "Codex reported an error",
        timedOut: false,
      });
      return;
    }

    if (notification.method === "item/started" || notification.method === "item/completed") {
      const item = (notification.params as { item?: Item }).item;
      if (!item) return;

      if (notification.method === "item/started" && isToolItem(item)) {
        context.queue.push({
          type: "tool_start",
          tool: toolName(item),
          args: toolArgs(item),
          label: labelFor(item),
          ...(item.id ? { callId: item.id } : {}),
        });
        return;
      }

      if (notification.method === "item/completed" && isToolItem(item)) {
        const failed =
          item.status === "failed" ||
          (typeof item.exitCode === "number" && item.exitCode !== 0) ||
          Boolean(item.error);
        const output =
          typeof item.aggregatedOutput === "string"
            ? item.aggregatedOutput
            : typeof item.error === "string"
              ? item.error
              : (item.error?.message ?? "");
        if (failed && output) {
          context.queue.push({
            type: "tool_output",
            tool: toolName(item),
            text: output,
            ...(item.id ? { callId: item.id } : {}),
          });
        }
        context.queue.push({
          type: "tool_end",
          tool: toolName(item),
          isError: failed,
          ...(item.id ? { callId: item.id } : {}),
        });
        return;
      }

      if (item.type === "agentMessage" && item.id && item.text) {
        if (!context.textDeltas.has(item.id)) context.queue.push({ type: "text", text: item.text });
      }
      return;
    }

    if (notification.method === "item/agentMessage/delta") {
      const params = notification.params as { itemId?: string; delta?: string };
      if (params.itemId) context.textDeltas.add(params.itemId);
      if (params.delta) context.queue.push({ type: "text", text: params.delta });
      return;
    }

    if (notification.method === "thread/tokenUsage/updated") {
      const params = notification.params as {
        tokenUsage?: { last?: TokenBreakdown; total?: TokenBreakdown };
      };
      const usage = runUsage(context.tokens, params.tokenUsage?.total, params.tokenUsage?.last);
      if (usage) context.setUsage(usage);
      return;
    }
  }
}
