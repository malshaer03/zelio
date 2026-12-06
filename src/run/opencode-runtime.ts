import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";

import { EventQueue } from "./claude-runtime.js";
import { CODING_AGENT_PROMPT } from "./prompt.js";
import type { AgentEvent, AgentRun, AgentRuntime, AgentSpawnOptions } from "./types.js";

/** A read-only job's whole budget; for a developer, how long one turn may stay silent. */
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const KILL_GRACE_MS = 2_000;
const STDERR_MAX = 4_000;
const TOOL_OUTPUT_MAX = 2_000;

/** OpenCode reads AGENTS.md into its session itself. */
export const OPENCODE_INSTRUCTION_FILES = ["AGENTS.md"] as const;

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : undefined;
const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const clip = (value: string, max: number): string => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
};

/**
 * OpenCode refuses a session id that does not start with `ses`, and creates
 * the session on first use of one that does. The board seeds its own id, so a
 * run keeps the same conversation across turns and restarts.
 */
export function opencodeSessionId(seed?: string): string {
  const trimmed = seed?.trim() ?? "";
  if (trimmed.startsWith("ses")) return trimmed;
  const body = trimmed.replace(/[^A-Za-z0-9]/g, "");
  return `ses_${body || randomBytes(13).toString("hex")}`;
}

/** The inline agent every Zelio run uses, defined through OPENCODE_CONFIG_CONTENT. */
export const OPENCODE_AGENT = "zelio";

/**
 * What the run may do. `write` keeps OpenCode's own defaults; `read` denies
 * edits, the shell and subagents (which could edit); `none` denies every tool,
 * for a planner turn that only answers. Built-in `plan` is not used: it denies
 * edits but still allows the shell.
 */
export type OpencodeAccess = "write" | "read" | "none";

const ACCESS_PERMISSIONS: Record<OpencodeAccess, Record<string, string>> = {
  write: {},
  read: { edit: "deny", bash: "deny", task: "deny" },
  none: { "*": "deny" },
};

/**
 * The environment that defines the `zelio` agent: the board's system prompt
 * (OpenCode has no flag for one) and the run's permissions. A config the
 * person already passes inline is kept, with the agent added to it.
 */
export function opencodeAgentEnv(input: {
  systemPrompt: string;
  access: OpencodeAccess;
  inherited?: string;
}): Record<string, string> {
  let base: Json = {};
  try {
    base = asObject(JSON.parse(input.inherited ?? "{}")) ?? {};
  } catch {
    base = {};
  }
  const agents = asObject(base.agent) ?? {};
  const config = {
    ...base,
    agent: {
      ...agents,
      [OPENCODE_AGENT]: {
        mode: "primary",
        description: "Zelio board run",
        prompt: input.systemPrompt,
        permission: ACCESS_PERMISSIONS[input.access],
      },
    },
  };
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) };
}

export function opencodeArgs(input: {
  sessionId: string;
  model?: string;
  message: string;
  /** Files attached to this message, such as a planner turn's images. */
  files?: readonly string[];
  /** Keep the session out of OpenCode's own session list. */
  archived?: boolean;
}): string[] {
  // --standalone gives the run its own server, so the shell tools inherit this
  // process's cwd and env (the ticket token) instead of the shared service's.
  const args = ["run", "--standalone", "--format", "json", "--session", input.sessionId];
  if (input.model) args.push("--model", input.model);
  // --auto approves only what the agent does not deny, so a permission prompt
  // never stalls a run nobody is watching and a read-only run stays read-only.
  args.push("--agent", OPENCODE_AGENT, "--auto");
  if (input.archived) args.push("--archived");
  for (const file of input.files ?? []) args.push("--file", file);
  // A message that starts with a dash would read as a flag.
  args.push(input.message.startsWith("-") ? ` ${input.message}` : input.message);
  return args;
}

function boardToolName(name: string): string {
  switch (name) {
    case "write":
    case "patch":
    case "multiedit":
      return "edit";
    case "glob":
    case "list":
      return "find";
    case "webfetch":
    case "websearch":
      return "web_search";
    default:
      return name;
  }
}

function describeTool(name: string, input: Json): { args: unknown; label: string } {
  const command = asString(input.command);
  const path = asString(input.filePath) ?? asString(input.path);
  const pattern = asString(input.pattern);
  const url = asString(input.url);
  const query = asString(input.query);
  switch (name) {
    case "bash":
      return {
        args: { command: command ?? "" },
        label: command ? "Running " + clip(command, 44) : "Running a command",
      };
    case "edit":
    case "write":
    case "patch":
    case "multiedit":
      return {
        args: { path: path ?? "" },
        label: path ? "Editing " + clip(path, 46) : "Editing files",
      };
    case "read":
      return {
        args: { path: path ?? "" },
        label: path ? "Reading " + clip(path, 46) : "Reading a file",
      };
    case "grep":
      return {
        args: { pattern: pattern ?? "" },
        label: pattern ? "Searching for “" + clip(pattern, 32) + "”" : "Searching files",
      };
    case "glob":
    case "list":
      return {
        args: { pattern: pattern ?? path ?? "" },
        label: pattern || path ? "Finding " + clip(pattern ?? path ?? "", 40) : "Finding files",
      };
    case "webfetch":
      return {
        args: { url: url ?? "" },
        label: url ? "Fetching " + clip(url, 46) : "Fetching a page",
      };
    case "websearch":
      return {
        args: { query: query ?? "" },
        label: query ? "Searching the web for “" + clip(query, 32) + "”" : "Searching the web",
      };
    default:
      return { args: input, label: clip(name, 40) };
  }
}

/**
 * Maps `opencode run --format json` lines to board events. Each line is an
 * envelope `{type, sessionID, part | error}`. A tool line arrives once, when
 * the call has finished, so it yields its start, output and end together.
 */
export class OpencodeStreamMapper {
  /** Error messages the stream reported; they explain a failed exit. */
  readonly errors: string[] = [];

  push(line: string): AgentEvent[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return [];
    }
    const event = asObject(parsed);
    if (!event) return [];
    const part = asObject(event.part) ?? {};
    switch (event.type) {
      case "text": {
        const text = asString(part.text);
        return text && text.trim() !== "" ? [{ type: "text", text }] : [];
      }
      case "tool_use": {
        const name = asString(part.tool) ?? "tool";
        const callId = asString(part.callID);
        const state = asObject(part.state) ?? {};
        const { args, label } = describeTool(name, asObject(state.input) ?? {});
        const tool = boardToolName(name);
        const isError = state.status === "error";
        const output = asString(isError ? state.error : state.output) ?? "";
        const events: AgentEvent[] = [{ type: "tool_start", tool, args, label, callId }];
        if (output !== "") {
          events.push({ type: "tool_output", tool, text: output.slice(-TOOL_OUTPUT_MAX), callId });
        }
        events.push({ type: "tool_end", tool, isError, callId });
        return events;
      }
      case "step_finish": {
        const tokens = asObject(part.tokens);
        if (!tokens) return [];
        const cache = asObject(tokens.cache) ?? {};
        return [
          {
            type: "usage",
            input:
              (asNumber(tokens.input) ?? 0) +
              (asNumber(cache.read) ?? 0) +
              (asNumber(cache.write) ?? 0),
            output: (asNumber(tokens.output) ?? 0) + (asNumber(tokens.reasoning) ?? 0),
            cost: asNumber(part.cost) ?? null,
          },
        ];
      }
      case "error": {
        const error = asObject(event.error);
        const message =
          asString(error?.message) ?? asString(asObject(error?.data)?.message) ?? "OpenCode error";
        this.errors.push(message);
        return [];
      }
      default:
        return [];
    }
  }
}

interface OpencodeRuntimeOptions {
  command?: string;
  timeoutMs?: number;
}

/**
 * OpenCode over `opencode run --format json`. The CLI answers one message per
 * process, so each turn is a process on the same session id: the first carries
 * the board's prompt, a continuation or a queued message starts the next. The
 * system prompt and permissions ride on the inline `zelio` agent. The
 * board seeds the session id and reports it, so a restart reopens the session.
 * `tools`, `shellGuard` and `reporting` are not supported on this harness; the
 * board runs its own gate, as it does for Codex and Claude Code.
 */
export class OpencodeRuntime implements AgentRuntime {
  private readonly command: string;
  private readonly timeoutMs: number;

  constructor(options: OpencodeRuntimeOptions = {}) {
    this.command = options.command?.trim() || "opencode";
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  sessionIdFromHarness(): boolean {
    return true;
  }

  instructionFilesFromHarness(): readonly string[] {
    return OPENCODE_INSTRUCTION_FILES;
  }

  spawn(cwd: string, prompt: string, options: AgentSpawnOptions = {}): AgentRun {
    const queue = new EventQueue();
    const sessionId = opencodeSessionId(options.sessionId);
    const model = options.model?.trim() || undefined;
    const command = this.command;
    const pending: string[] = [];
    const agentEnv = opencodeAgentEnv({
      systemPrompt: options.systemPrompt ?? CODING_AGENT_PROMPT,
      access: options.readOnly ? "read" : "write",
      inherited: options.env?.OPENCODE_CONFIG_CONTENT ?? process.env.OPENCODE_CONFIG_CONTENT,
    });

    let aborted = false;
    let finished = false;
    let timedOut = false;
    let child: ChildProcessWithoutNullStreams | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let timer: NodeJS.Timeout | undefined;

    const finish = (event: AgentEvent): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      timer = undefined;
      queue.push(event);
      queue.finish();
    };

    const kill = (): void => {
      const current = child;
      if (!current || current.exitCode !== null) return;
      current.kill("SIGINT");
      killTimer = setTimeout(() => current.kill("SIGKILL"), KILL_GRACE_MS);
    };

    const interrupt = (): void => {
      kill();
      finish({ type: "exit", code: null, stderr: "", timedOut, spawnError: false });
    };

    // Same clock as Claude Code: one budget for a read-only job, a silence
    // budget per turn for a developer that stops while the board checks.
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

    const runTurn = (message: string): void => {
      if (finished) return;
      startClock();
      const mapper = new OpencodeStreamMapper();
      let stdoutBuffer = "";
      let stderr = "";
      const args = opencodeArgs({ sessionId, model, message });
      const turn = spawn(command, args, {
        cwd,
        stdio: "pipe",
        env: { ...process.env, ...options.env, ...agentEnv },
      });
      child = turn;

      const handleLine = (line: string): void => {
        if (!options.readOnly) timer?.refresh();
        for (const event of mapper.push(line)) {
          if (finished) return;
          queue.push(event);
        }
      };

      turn.stdin.on("error", () => undefined);
      turn.stdin.end();
      turn.stdout.setEncoding("utf8");
      turn.stdout.on("data", (chunk: string) => {
        stdoutBuffer += chunk;
        let newline = stdoutBuffer.indexOf("\n");
        while (newline !== -1) {
          handleLine(stdoutBuffer.slice(0, newline));
          stdoutBuffer = stdoutBuffer.slice(newline + 1);
          if (finished) return;
          newline = stdoutBuffer.indexOf("\n");
        }
      });
      turn.stderr.setEncoding("utf8");
      turn.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-STDERR_MAX);
      });
      turn.on("error", (error) => {
        finish({
          type: "exit",
          code: null,
          stderr: error.message,
          timedOut,
          spawnError: turn.pid === undefined,
        });
      });
      turn.on("close", (code) => {
        clearTimeout(killTimer);
        if (finished) return;
        if (stdoutBuffer.trim() !== "") handleLine(stdoutBuffer);
        if (code !== 0 || mapper.errors.length > 0) {
          const reason = [...mapper.errors, stderr.trim()].filter(Boolean).join("\n");
          finish({ type: "exit", code: code || 1, stderr: reason, timedOut, spawnError: false });
          return;
        }
        queue.push({ type: "settled" });
        pauseClock();
        onSettled();
      });
    };

    const onSettled = (): void => {
      if (pending.length > 0) {
        runTurn(pending.splice(0).join("\n\n"));
        return;
      }
      const next = options.continuationPrompt;
      if (!next) {
        finish({ type: "exit", code: 0, stderr: "", timedOut, spawnError: false });
        return;
      }
      void Promise.resolve()
        .then(() => next())
        .catch(() => undefined)
        .then((answer) => {
          if (finished || aborted) return;
          if (typeof answer === "string" && answer.trim() !== "") runTurn(answer);
          else finish({ type: "exit", code: 0, stderr: "", timedOut, spawnError: false });
        });
    };

    queue.push({ type: "session", id: sessionId });
    runTurn(prompt);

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
        // One message per process: it waits for the turn in flight to end.
        pending.push(text);
        return true;
      },
    };
  }
}
