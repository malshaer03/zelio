import { CodexClient, type CodexNotification } from "./codex-client.js";
import { codexPlannerConfig } from "./codex-planner-config.js";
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
This session has a shell and apply_patch, not separate read, search or edit tools. References to Pi-specific tools or batching apply only when those tools are available; they do not prevent you from inspecting, editing, verifying, and reporting this ticket. Run each verification command you cite in a result report as its own shell call in the ticket worktree.`;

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
  commandActions?: { command: string }[];
  cwd?: string;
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

/** Codex displays the shell invocation. The board matches evidence against the command the agent ran. */
function commandInWorktree(item: Item, cwd: string): string | undefined {
  const action = item.commandActions?.length === 1 ? item.commandActions[0]?.command : undefined;
  if (!action || item.cwd !== cwd || !item.command) return item.command;
  const argument = /^(?:\/[\w./-]*\/)?(?:sh|bash|zsh|dash) -l?c (.+)$/s.exec(item.command)?.[1];
  // commandActions is a best-effort parse. A single recognized action may be
  // only part of a pipeline, so require the entire shell argument to match.
  return argument === action || argument === `'${action}'` || argument === `"${action}"`
    ? action
    : item.command;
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
      options.shellGuard === true,
    );
    let threadId: string | null = options.sessionId?.trim() || null;
    let turnId: string | null = null;
    let aborted = false;
    let finished = false;
    let usage: { input: number; output: number } | null = null;
    let reported = { input: 0, output: 0 };
    let timer: NodeJS.Timeout | undefined;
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

    const finish = (event: Extract<AgentEvent, { type: "exit" }>): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      client.close();
      setTimeout(() => client.kill(), KILL_GRACE_MS).unref();
      queue.push(event);
      queue.finish();
    };

    const stop = (timedOut: boolean): void => {
      if (finished) return;
      aborted = true;
      if (threadId && turnId) {
        void client.request("turn/interrupt", { threadId, turnId }).catch(() => {});
      }
      const reason = options.readOnly
        ? "Codex run reached its time limit"
        : "Codex turn timed out after inactivity";
      finish({ type: "exit", code: null, stderr: timedOut ? reason : "", timedOut });
    };

    // Read-only jobs keep their wall-clock budget. A developer can work across
    // several turns; only silence from its active turn counts toward its limit.
    if (options.readOnly) timer = setTimeout(() => stop(true), this.timeoutMs);
    const startTurn = async (text: string): Promise<void> => {
      const started = (await client.request("turn/start", {
        threadId,
        input: [{ type: "text", text }],
        model: options.model?.trim() || undefined,
        effort: effort(options.thinking),
        sandboxPolicy: options.readOnly
          ? { type: "readOnly", networkAccess: true }
          : { type: "dangerFullAccess" },
      })) as { turn?: { id?: string } };
      if (finished) return;
      turnId = started.turn?.id ?? null;
      if (!turnId) throw new Error("Codex did not return a turn id");
      if (!options.readOnly) timer = setTimeout(() => stop(true), this.timeoutMs);
    };

    const run = async (): Promise<void> => {
      let running = false;
      try {
        await client.initialize();
        if (finished) return;
        const isolatedReadOnly = options.readOnly && options.tools !== undefined;
        const threadConfig = isolatedReadOnly
          ? await codexPlannerConfig(client, cwd, { webSearch: false })
          : undefined;
        if (finished) return;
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
                ...(threadConfig ? { config: threadConfig } : {}),
              })
            : await client.request("thread/start", {
                ephemeral: false,
                cwd,
                developerInstructions: instructions,
                model: options.model?.trim() || undefined,
                sandbox,
                approvalPolicy: "never",
                ...(threadConfig ? { config: threadConfig } : {}),
              })
        ) as { thread?: { id?: string } };

        if (finished) return;
        threadId = thread.thread?.id ?? threadId;
        if (!threadId) throw new Error("Codex did not return a thread id");
        queue.push({ type: "session", id: threadId });
        await startTurn(prompt);
        running = true;

        for await (const notification of client.events) {
          if (finished) return;
          if (notification.method === "__exit") {
            const exit = notification.params as { code: number | null; stderr: string };
            finish({
              type: "exit",
              code: exit.code || 1,
              stderr: exit.stderr || "Codex app-server exited before the turn completed",
              timedOut: false,
            });
            return;
          }
          const params = notification.params as {
            threadId?: string;
            turnId?: string;
            turn?: { id?: string; status?: string; error?: { message?: string } | null };
            willRetry?: boolean;
            error?: { message?: string };
          } | null;
          if (
            !turnId ||
            params?.threadId !== threadId ||
            (params.turnId ?? params.turn?.id) !== turnId
          )
            continue;
          if (!options.readOnly) timer?.refresh();

          if (notification.method === "error" && !params.willRetry) {
            throw new Error(params.error?.message ?? "Codex reported an error");
          }
          if (notification.method === "turn/completed") {
            const status = params.turn?.status;
            if (status !== "completed") {
              throw new Error(
                params.turn?.error?.message ??
                  (status === "interrupted" ? "Codex turn was interrupted" : "Codex turn failed"),
              );
            }
            turnId = null;
            clearTimeout(timer);
            textDeltas.clear();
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
            const next = options.readOnly ? undefined : await continuation();
            if (finished) return;
            if (!next) {
              finish({ type: "exit", code: 0, stderr: "", timedOut: false });
              return;
            }
            await startTurn(next);
            continue;
          }
          this.handle(notification, {
            cwd,
            queue,
            textDeltas,
            setUsage: (next) => {
              usage = next;
            },
            tokens,
          });
        }
      } catch (error) {
        finish({
          type: "exit",
          code: running ? 1 : null,
          stderr: error instanceof Error ? error.message : "Codex run failed",
          timedOut: false,
          spawnError: !running,
        });
      }
    };

    void run();

    return {
      events: queue.events,
      get aborted() {
        return aborted;
      },
      abort: () => stop(false),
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
      cwd: string;
      queue: EventQueue;
      textDeltas: Set<string>;
      setUsage: (usage: { input: number; output: number } | null) => void;
      tokens: TokenLedger;
    },
  ): void {
    if (notification.method === "item/started" || notification.method === "item/completed") {
      const item = (notification.params as { item?: Item }).item;
      if (!item) return;

      if (notification.method === "item/started" && isToolItem(item)) {
        if (item.type === "commandExecution") item.command = commandInWorktree(item, context.cwd);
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
          item.status === "declined" ||
          (item.type === "commandExecution" && item.exitCode !== 0) ||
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
