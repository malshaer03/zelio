import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { toolResultText } from "../run/actions.js";
import { piPackageExtensionArgs } from "../run/pi-packages.js";
import { thinkingArgs } from "../run/thinking.js";
import type { AgentEvent } from "../run/types.js";
import type { PlannerRequest, PlannerSession } from "./session.js";

const TOOLS = "read,grep,find,ls,web_search,web_fetch,explore";
/** Chat mode codes: the planner's read set plus edit/write/bash. */
const CHAT_TOOLS = "read,grep,find,ls,web_search,web_fetch,explore,edit,write,bash";
const EXTENSION = new URL("./web.js", import.meta.url);
const KILL_GRACE_MS = 2_000;

const clip = (value: string, max: number): string => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
};

/**
 * The label for one planner tool call. pi emits the tool name and arguments, so
 * the panel says what is happening instead of guessing at a phase.
 */
export function toolLabel(tool: string, args: unknown): string {
  const fields = (args ?? {}) as Record<string, unknown>;
  const text = (key: string): string =>
    typeof fields[key] === "string" ? (fields[key] as string) : "";

  switch (tool) {
    case "read": {
      const path = text("path") || text("file_path");
      return path ? "Reading " + clip(path, 46) : "Reading a file";
    }
    case "grep": {
      const pattern = text("pattern") || text("query");
      return pattern ? "Searching the repo for “" + clip(pattern, 32) + "”" : "Searching the repo";
    }
    case "find": {
      const pattern = text("pattern");
      return pattern ? "Finding files matching “" + clip(pattern, 32) + "”" : "Finding files";
    }
    case "ls": {
      const path = text("path");
      return path ? "Listing " + clip(path, 46) : "Listing the repo";
    }
    case "web_search": {
      const query = text("query") || text("q");
      return query ? "Searching the web for “" + clip(query, 32) + "”" : "Searching the web";
    }
    case "web_fetch": {
      const url = text("url");
      if (!url) return "Fetching a page";
      try {
        return "Fetching " + clip(new URL(url).host, 40);
      } catch {
        return "Fetching " + clip(url, 40);
      }
    }
    default:
      return clip(tool, 40);
  }
}

interface RpcRecord {
  type?: string;
  assistantMessageEvent?: { type?: string; delta?: string };
  toolName?: string;
  args?: unknown;
  result?: unknown;
  isError?: boolean;
  message?: { errorMessage?: unknown; stopReason?: unknown };
}

export interface PiPlannerOptions extends PlannerRequest {
  command: string;
  /**
   * `-e` args loading the user's personal pi packages beside `--no-extensions`,
   * so package providers serve the models the picker offers. Tests inject
   * fixed args; production reads the installed packages.
   */
  packageExtensionArgs?: string[];
}

/**
 * pi over RPC for one planning turn. It owns the process and the wire format;
 * the budget loop owns what to do with the events.
 */
export class PiPlannerSession implements PlannerSession {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly queue: AgentEvent[] = [];
  private wake: (() => void) | undefined;
  private finished = false;
  private wasAborted = false;
  private stderr = "";
  /** The provider's own error (402, auth, …) from an assistant message that produced no text. */
  private providerError: string | null = null;
  private killTimer: NodeJS.Timeout | undefined;
  readonly events: AsyncIterable<AgentEvent>;

  constructor(options: PiPlannerOptions) {
    const packageExtensionArgs =
      options.packageExtensionArgs ?? piPackageExtensionArgs(options.command);
    this.child = spawn(
      options.command,
      [
        "--mode",
        "rpc",
        "--no-session",
        "--no-mcp",
        "--no-extensions",
        // --no-extensions also drops the user's installed pi packages, and a
        // package can be the provider behind a picked model. Load the personal
        // ones by path; the ticket repository's project packages stay out.
        ...packageExtensionArgs,
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        ...(options.noTools
          ? ["--no-tools"]
          : [
              "--extension",
              EXTENSION.href,
              "--tools",
              options.mode === "chat" ? CHAT_TOOLS : TOOLS,
            ]),
        "--system-prompt",
        options.systemPrompt,
        ...(options.model?.trim() ? ["--model", options.model.trim()] : []),
        ...thinkingArgs(options.thinking),
      ],
      { cwd: options.cwd, stdio: ["pipe", "pipe", "pipe"] },
    ) as ChildProcessWithoutNullStreams;

    this.events = this.iterate();
    this.child.stdin.on("error", () => {});
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });

    let buffer = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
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
        this.read(record);
      }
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

    this.child.on("exit", (code) => {
      clearTimeout(this.killTimer);
      const stderr = [this.stderr.trim(), this.providerError ? `error: ${this.providerError}` : ""]
        .filter(Boolean)
        .join("\n");
      this.finish({ type: "exit", code, stderr, timedOut: false });
    });

    this.child.stdin.write(
      JSON.stringify({
        id: options.id,
        type: "prompt",
        message: options.prompt,
        ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
      }) + "\n",
    );
  }

  private read(record: RpcRecord): void {
    // A refused turn (dead balance, bad model) ends the assistant message in
    // an error with no text at all. Keep the provider's words: without them
    // the loop can only report that nothing came back.
    if (
      record.type === "message_end" &&
      typeof record.message?.errorMessage === "string" &&
      record.message.errorMessage
    ) {
      this.providerError = record.message.errorMessage;
    }
    if (record.type === "message_update" && record.assistantMessageEvent?.type === "text_delta") {
      this.push({ type: "text", text: record.assistantMessageEvent.delta ?? "" });
    }

    if (record.type === "tool_execution_start" && record.toolName) {
      this.push({
        type: "tool_start",
        tool: record.toolName,
        args: record.args,
        label: toolLabel(record.toolName, record.args),
      });
    }

    if (record.type === "tool_execution_end" && record.toolName) {
      if (record.isError) {
        const output = toolResultText(record.result);
        if (output) {
          this.push({ type: "tool_output", tool: record.toolName, text: output });
        }
      }
      this.push({
        type: "tool_end",
        tool: record.toolName,
        isError: Boolean(record.isError),
      });
    }

    if (record.type === "agent_settled") this.push({ type: "settled" });
  }

  private push(event: AgentEvent): void {
    this.queue.push(event);
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  private finish(event: AgentEvent): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.killTimer);
    this.push(event);
  }

  private async *iterate(): AsyncGenerator<AgentEvent> {
    for (;;) {
      if (this.queue.length === 0) {
        if (this.finished) return;
        // oxlint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
      const event = this.queue.shift();
      if (!event) continue;
      yield event;
      if (event.type === "exit") return;
    }
  }

  private send(record: Record<string, unknown>): void {
    if (this.finished) return;
    try {
      this.child.stdin.write(JSON.stringify(record) + "\n");
    } catch {
      // The process is gone; its exit event is the answer.
    }
  }

  steer(text: string): void {
    this.send({ id: "budget-steer", type: "steer", message: text });
  }

  interrupt(): void {
    this.send({ id: "budget-stop", type: "abort" });
  }

  prompt(text: string): void {
    this.send({ id: "budget-wrapup", type: "prompt", message: text });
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
    this.child.kill("SIGTERM");
    this.killTimer = setTimeout(() => this.child.kill("SIGKILL"), KILL_GRACE_MS);
  }

  get aborted(): boolean {
    return this.wasAborted;
  }
}
