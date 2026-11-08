import { spawn } from "node:child_process";

import { clip, stripWorktreeCd, toolResultText } from "./actions.js";
import { bashGuardReason } from "./bash-guard.js";
import { CODING_AGENT_PROMPT } from "./prompt.js";
import { resolveThinkingLevel, thinkingArgs, type ThinkingLevel } from "./thinking.js";
import type { AgentEvent, AgentRun, AgentRuntime, AgentSpawnOptions } from "./types.js";

/** A ticket can be a long job; the timeout is a backstop, not a turn budget. */
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const KILL_GRACE_MS = 2_000;
/** Stable, machine-independent tools for ticket runs; local pi defaults are irrelevant. */
export const DEVELOPER_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;
/** The same honest labels as the panel, without depending on the planner. */
export function runToolLabel(tool: string, args: unknown): string {
  const fields = (args ?? {}) as Record<string, unknown>;
  const text = (key: string): string =>
    typeof fields[key] === "string" ? (fields[key] as string) : "";

  switch (tool) {
    case "read": {
      const path = text("path") || text("file_path");
      return path ? `Reading ${clip(path, 46)}` : "Reading a file";
    }
    case "grep": {
      const pattern = text("pattern") || text("query");
      return pattern ? `Searching for “${clip(pattern, 32)}”` : "Searching the repo";
    }
    case "find": {
      const pattern = text("pattern");
      return pattern ? `Finding “${clip(pattern, 32)}”` : "Finding files";
    }
    case "ls": {
      const path = text("path");
      return path ? `Listing ${clip(path, 46)}` : "Listing the repo";
    }
    case "bash": {
      // Ticket commands start with `cd <worktree> &&`; spending the label on a
      // path the person already knows hides the part that says what it runs.
      const command = stripWorktreeCd(text("command"));
      return command ? `Running ${clip(command, 44)}` : "Running a command";
    }
    case "edit":
    case "write": {
      const path = text("path") || text("file_path");
      return path ? `Editing ${clip(path, 46)}` : "Editing a file";
    }
    default:
      return clip(tool, 40);
  }
}

export interface PiRpcOptions {
  /** Defaults to ZELIO_HARNESS or `pi`. */
  command?: string;
  timeoutMs?: number;
  /**
   * Fallback thinking level for a spawn that does not name one. Ticket runs
   * pass their profile's level; tests and direct callers use this.
   */
  thinking?: ThinkingLevel;
}

interface RpcRecord {
  type?: string;
  assistantMessageEvent?: { type?: string; delta?: string };
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  partialResult?: unknown;
  result?: unknown;
  isError?: boolean;
  message?: { usage?: unknown };
}

/**
 * The token counts and the dollar cost worth keeping. Providers and pi versions
 * disagree about the field names, so both the short and the snake_case
 * spellings are read; a message with no numeric usage is not a zero, it is
 * silence.
 *
 * A provider reports prompt tokens in three buckets: fresh input, cache reads
 * and cache writes. Counting only `input` recorded the smallest one, so a long
 * cached run looked nearly free. Input here is every token the model was sent,
 * which also makes input + output match pi's own `totalTokens`.
 *
 * The cost is whatever the harness says it spent. pi reports a priced message as
 * `cost: { input, output, cacheRead, cacheWrite, total }`, while older harnesses
 * put one number on `cost`; both are read. A usage object that carries tokens
 * but no cost is `cost: null`, not zero: a harness that does not price its own
 * messages must not look free.
 */
export function readUsage(
  usage: unknown,
): { input: number; output: number; cost: number | null } | null {
  if (!usage || typeof usage !== "object") return null;
  const fields = usage as Record<string, unknown>;
  const count = (...names: string[]): number | undefined => {
    for (const name of names) {
      const value = fields[name];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
    }
    return undefined;
  };
  const input = count("input", "input_tokens", "inputTokens");
  const output = count("output", "output_tokens", "outputTokens");
  // pi 1.4 nests the dollars under `cost.total`, so the flat lookup finds no
  // number there; reading only `cost` reported every real run as unpriced.
  const costField = fields.cost;
  const nestedTotal =
    costField && typeof costField === "object"
      ? (costField as Record<string, unknown>).total
      : undefined;
  const cost =
    count("cost", "cost_usd", "totalCost", "total_cost", "total_cost_usd") ??
    (typeof nestedTotal === "number" && Number.isFinite(nestedTotal) && nestedTotal >= 0
      ? nestedTotal
      : null);
  if (input === undefined && output === undefined && cost === null) return null;
  const cacheRead = count("cacheRead", "cache_read", "cacheReadTokens", "cache_read_tokens") ?? 0;
  const cacheWrite =
    count("cacheWrite", "cache_write", "cacheWriteTokens", "cache_write_tokens") ?? 0;
  return { input: (input ?? 0) + cacheRead + cacheWrite, output: output ?? 0, cost };
}

/**
 * pi over RPC, with the event shapes the M0 spike documented: LF-delimited
 * JSONL, `agent_settled` as the only reliable end of work, and no exit until
 * stdin closes.
 */
export class PiRpcRuntime implements AgentRuntime {
  private readonly command: string;
  private readonly timeoutMs: number;
  private readonly fallbackThinking: ThinkingLevel;

  constructor(options: PiRpcOptions = {}) {
    this.command = options.command ?? process.env.ZELIO_HARNESS ?? "pi";
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fallbackThinking =
      options.thinking ??
      resolveThinkingLevel(process.env.ZELIO_AGENT_THINKING, "ZELIO_AGENT_THINKING", "low");
  }

  spawn(cwd: string, prompt: string, options: AgentSpawnOptions = {}): AgentRun {
    const thinking = options.thinking ?? this.fallbackThinking;
    // A profile may name its own harness; an empty value means the server's
    // default (ZELIO_HARNESS, then `pi`).
    const command = options.command?.trim() || this.command;
    // A session is how a run outlives the process that was running it: the
    // board opens the same id again after a restart, so the agent keeps its
    // conversation instead of being briefed a second time. `--no-session` is
    // only the fallback for a caller that has nowhere to keep one.
    const sessionArgs = options.sessionId
      ? [
          "--session-id",
          options.sessionId,
          ...(options.sessionDir ? ["--session-dir", options.sessionDir] : []),
        ]
      : ["--no-session"];
    const child = spawn(
      command,
      [
        "--mode",
        "rpc",
        ...sessionArgs,
        "--no-mcp",
        "--no-extensions",
        "--tools",
        DEVELOPER_TOOLS.join(","),
        "--no-skills",
        "--no-prompt-templates",
        "--system-prompt",
        options.systemPrompt ?? CODING_AGENT_PROMPT,
        ...(options.model?.trim() ? ["--model", options.model.trim()] : []),
        ...thinkingArgs(thinking),
      ],
      {
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: options.env ? { ...process.env, ...options.env } : process.env,
      },
    );

    const events: AgentEvent[] = [];
    let finished = false;
    let terminal = false;
    let wake: (() => void) | undefined;
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let killTimer: NodeJS.Timeout | undefined;

    const signal = () => {
      const resume = wake;
      wake = undefined;
      resume?.();
    };

    const push = (event: AgentEvent) => {
      events.push(event);
      signal();
    };

    /**
     * Tools disagree about `partialResult`: bash reports the whole output so
     * far, others report only the newest chunk. Both collapse to a delta here,
     * so the board can append what it receives without thinking about it.
     */
    const toolOutputs = new Map<string, string>();
    /**
     * Bash calls the guard refused. The harness's own result replaces nothing
     * here: whatever the shell printed — the file body, a diff of it — is not
     * evidence worth carrying into the transcript, so only the refusal travels.
     */
    const refused = new Set<string>();
    const pushToolText = (record: RpcRecord, raw: unknown) => {
      const tool = record.toolName ?? "tool";
      const id = record.toolCallId ?? tool;
      if (refused.has(id)) return;
      const text = toolResultText(raw);
      if (!text) return;
      const seen = toolOutputs.get(id) ?? "";
      const cumulative = text.startsWith(seen);
      const delta = cumulative ? text.slice(seen.length) : text;
      toolOutputs.set(id, cumulative ? text : seen + text);
      if (delta) push({ type: "tool_output", tool, text: delta });
    };

    const finish = (event: AgentEvent) => {
      if (terminal) return;
      terminal = true;
      finished = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      push(event);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, this.timeoutMs);

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });

    child.stdin.on("error", () => {
      // The harness can exit before the prompt is written; `exit` below is the
      // event that matters, not EPIPE on a dead pipe.
    });

    // LF only: `readline` also splits U+2028/U+2029, which are legal in JSON.
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;

        let record: RpcRecord;
        try {
          record = JSON.parse(line) as RpcRecord;
        } catch {
          continue;
        }

        if (
          record.type === "message_update" &&
          record.assistantMessageEvent?.type === "text_delta"
        ) {
          push({ type: "text", text: record.assistantMessageEvent.delta ?? "" });
        }

        if (record.type === "tool_execution_start" && record.toolName) {
          push({
            type: "tool_start",
            tool: record.toolName,
            args: record.args,
            label: runToolLabel(record.toolName, record.args),
          });
          const bashCommand = (record.args as { command?: unknown } | undefined)?.command;
          // The name is pinned by DEVELOPER_TOOLS above: a harness that renamed
          // its shell tool could not run one, so `bash` is the only spelling a
          // ticket run reaches this branch with.
          const refusal =
            record.toolName === "bash" && typeof bashCommand === "string"
              ? bashGuardReason(bashCommand)
              : null;
          if (refusal) {
            refused.add(record.toolCallId ?? "bash");
            push({ type: "tool_output", tool: "bash", text: refusal });
          }
        }

        // A long command is the one case where nothing else moves for minutes.
        if (record.type === "tool_execution_update") pushToolText(record, record.partialResult);

        // The per-message usage is authoritative; `message_update` usage is
        // cumulative per response and must not be summed.
        if (record.type === "message_end") {
          const usage = readUsage(record.message?.usage);
          if (usage) push({ type: "usage", ...usage });
        }

        if (record.type === "tool_execution_end" && record.toolName) {
          // Belt and braces: the final result fills in whatever the updates missed.
          pushToolText(record, record.result);
          const id = record.toolCallId ?? record.toolName;
          const wasRefused = refused.delete(id);
          toolOutputs.delete(id);
          push({
            type: "tool_end",
            tool: record.toolName,
            // A refusal is a failed call even if the shell exited zero.
            isError: Boolean(record.isError) || wasRefused,
          });
        }

        if (record.type === "agent_settled") {
          push({ type: "settled" });
          child.stdin.end();
        }
      }
    });

    child.on("error", (error) => {
      finish({
        type: "exit",
        code: null,
        stderr: `${command}: ${error.message}`,
        timedOut,
        // A command that cannot be found ends before it ever speaks; the run
        // manager has to record a failure, not a silent clean exit.
        spawnError: true,
      });
    });

    child.on("exit", (code) => {
      finish({ type: "exit", code, stderr: stderr.trim(), timedOut });
    });

    child.stdin.write(JSON.stringify({ id: "ticket-1", type: "prompt", message: prompt }) + "\n");

    const abort = () => {
      if (finished || aborted) return;
      aborted = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
    };

    const iterator = (async function* iterate(): AsyncGenerator<AgentEvent> {
      for (;;) {
        if (events.length === 0) {
          if (finished) return;
          // Waiting for the next process event is the generator's whole job.
          // oxlint-disable-next-line no-await-in-loop
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        const event = events.shift();
        if (!event) continue;
        yield event;
        if (event.type === "exit") return;
      }
    })();

    return {
      events: iterator,
      get aborted() {
        return aborted;
      },
      abort,
    };
  }
}
