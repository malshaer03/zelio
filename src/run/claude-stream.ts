import type { ThinkingLevel } from "./thinking.js";
import type { AgentEvent } from "./types.js";

type Json = Record<string, unknown>;

const TOOL_OUTPUT_MAX = 2000;

const clip = (value: string, max: number): string => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
};

const asObject = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : undefined;

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The claude CLI's effort vocabulary: off and minimal both run as low. */
export function claudeEffort(
  level: ThinkingLevel | undefined,
): "low" | "medium" | "high" | "xhigh" | "max" | undefined {
  if (level === undefined) return undefined;
  if (level === "off" || level === "minimal") return "low";
  return level;
}

const CLAUDE_TOOL_NAMES: Record<string, string> = {
  read: "Read",
  bash: "Bash",
  edit: "Edit",
  write: "Write",
  grep: "Grep",
  find: "Glob",
  ls: "Glob",
};

/** Maps the board's pi-style tool names to Claude Code tool names, de-duplicated. */
export function claudeToolNames(tools: readonly string[]): string[] {
  const names = new Set<string>();
  for (const tool of tools) {
    const mapped = CLAUDE_TOOL_NAMES[tool];
    if (mapped !== undefined) names.add(mapped);
  }
  return [...names];
}

const BASE_ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--strict-mcp-config",
  "--no-chrome",
  "--permission-mode",
  "bypassPermissions",
];

/** Inline settings layered over the user and project sources on a native-skills run. */
const NATIVE_SKILL_SETTINGS = JSON.stringify({ disableAllHooks: true });

/**
 * The argv after the `claude` command. `--bare` is deliberately never emitted:
 * it blocks subscription logins.
 */
export function claudeArgs(input: {
  model?: string;
  thinking?: ThinkingLevel;
  sessionId?: string;
  resume?: boolean;
  systemPrompt?: string;
  tools: readonly string[];
  nativeSkills?: boolean;
  persist: boolean;
}): string[] {
  const args = [...BASE_ARGS];
  // Skills are found through the user and project settings sources, so native
  // skills need them on. Hooks stay off: the person's own hooks are not part of
  // a board run, and the isolated default never loaded them either. Slash
  // commands are disabled only when skills are, since the flag turns off both.
  args.splice(
    args.indexOf("--strict-mcp-config"),
    0,
    "--setting-sources",
    input.nativeSkills ? "user,project" : "",
  );
  if (input.nativeSkills) {
    args.splice(args.indexOf("--strict-mcp-config"), 0, "--settings", NATIVE_SKILL_SETTINGS);
  } else {
    args.splice(args.indexOf("--no-chrome"), 0, "--disable-slash-commands");
  }
  if (input.model) args.push("--model", input.model);
  const effort = claudeEffort(input.thinking);
  if (effort !== undefined) args.push("--effort", effort);
  if (input.systemPrompt) args.push("--append-system-prompt", input.systemPrompt);
  // An empty list is an empty-string argument, which disables every tool.
  args.push("--tools", input.tools.join(","));
  if (input.persist && input.sessionId) {
    args.push(input.resume ? "--resume" : "--session-id", input.sessionId);
  }
  if (!input.persist) args.push("--no-session-persistence");
  return args;
}

function boardToolName(name: string): string {
  switch (name) {
    case "Bash":
      return "bash";
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return "edit";
    case "WebSearch":
    case "WebFetch":
      return "web_search";
    case "Read":
      return "read";
    case "Grep":
      return "grep";
    case "Glob":
      return "find";
    default:
      return name.toLowerCase();
  }
}

function describeTool(name: string, input: Json): { args: unknown; label: string } {
  const command = asString(input.command);
  const path = asString(input.file_path) ?? asString(input.notebook_path) ?? asString(input.path);
  const pattern = asString(input.pattern);
  const query = asString(input.query);
  const url = asString(input.url);
  switch (name) {
    case "Bash":
      return {
        args: { command: command ?? "" },
        label: command ? "Running " + clip(command, 44) : "Running a command",
      };
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return {
        args: { path: path ?? "" },
        label: path ? "Editing " + clip(path, 46) : "Editing files",
      };
    case "WebSearch":
      return {
        args: { query: query ?? "" },
        label: query ? "Searching the web for “" + clip(query, 32) + "”" : "Searching the web",
      };
    case "WebFetch":
      return {
        args: { url: url ?? "" },
        label: url ? "Fetching " + clip(url, 46) : "Fetching a page",
      };
    case "Read":
      return {
        args: { path: path ?? "" },
        label: path ? "Reading " + clip(path, 46) : "Reading a file",
      };
    case "Grep":
      return {
        args: { pattern: pattern ?? "" },
        label: pattern ? "Searching for “" + clip(pattern, 32) + "”" : "Searching files",
      };
    case "Glob":
      return {
        args: { pattern: pattern ?? "" },
        label: pattern ? "Finding " + clip(pattern, 40) : "Finding files",
      };
    default:
      return { args: input, label: clip(name, 40) };
  }
}

/** Text of a tool result: a plain string, or the text blocks of an array. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  return asArray(content)
    .map((block) => {
      const object = asObject(block);
      return object?.type === "text" ? (asString(object.text) ?? "") : "";
    })
    .filter((text) => text !== "")
    .join("\n");
}

function parseLine(line: string): Json | undefined {
  if (line.trim() === "") return undefined;
  try {
    return asObject(JSON.parse(line));
  } catch {
    return undefined;
  }
}

/**
 * Turns the claude CLI's stream-json output into board events. Text comes from
 * the partial deltas only; the `assistant` message repeats the same text, so
 * reading both would print every sentence twice. Subagent traffic
 * (`parent_tool_use_id` set) belongs to the subagent and is dropped.
 */
export class ClaudeStreamMapper {
  private session: string | null = null;
  private announced = false;
  private readonly toolNames = new Map<string, string>();

  get sessionId(): string | null {
    return this.session;
  }

  push(line: string): AgentEvent[] {
    const message = parseLine(line);
    if (!message) return [];
    const parent = message.parent_tool_use_id;
    if (parent !== undefined && parent !== null) return [];
    switch (message.type) {
      case "system":
        return this.system(message);
      case "stream_event":
        return this.streamEvent(message);
      case "assistant":
        return this.assistant(message);
      case "user":
        return this.user(message);
      case "result":
        return this.result(message);
      default:
        return [];
    }
  }

  private system(message: Json): AgentEvent[] {
    const id = asString(message.session_id);
    if (message.subtype !== "init" || id === undefined) return [];
    this.session = id;
    if (this.announced) return [];
    this.announced = true;
    return [{ type: "session", id }];
  }

  private streamEvent(message: Json): AgentEvent[] {
    const event = asObject(message.event);
    if (event?.type !== "content_block_delta") return [];
    const delta = asObject(event.delta);
    if (delta?.type !== "text_delta") return [];
    const text = asString(delta.text);
    return text ? [{ type: "text", text }] : [];
  }

  private assistant(message: Json): AgentEvent[] {
    const content = asArray(asObject(message.message)?.content);
    const events: AgentEvent[] = [];
    for (const block of content) {
      const object = asObject(block);
      if (object?.type !== "tool_use") continue;
      const name = asString(object.name);
      if (name === undefined) continue;
      const id = asString(object.id);
      const tool = boardToolName(name);
      if (id !== undefined) this.toolNames.set(id, tool);
      const input = asObject(object.input) ?? {};
      const { args, label } = describeTool(name, input);
      events.push({
        type: "tool_start",
        tool,
        args,
        label,
        ...(id !== undefined ? { callId: id } : {}),
      });
    }
    return events;
  }

  private user(message: Json): AgentEvent[] {
    const content = asArray(asObject(message.message)?.content);
    const events: AgentEvent[] = [];
    for (const block of content) {
      const object = asObject(block);
      if (object?.type !== "tool_result") continue;
      const id = asString(object.tool_use_id);
      const tool = (id !== undefined ? this.toolNames.get(id) : undefined) ?? "tool";
      const isError = object.is_error === true;
      const callId = id !== undefined ? { callId: id } : {};
      if (id !== undefined) this.toolNames.delete(id);
      if (isError) {
        const text = resultText(object.content);
        const clipped =
          text.length > TOOL_OUTPUT_MAX ? text.slice(0, TOOL_OUTPUT_MAX - 1) + "…" : text;
        events.push({ type: "tool_output", tool, text: clipped, ...callId });
      }
      events.push({ type: "tool_end", tool, isError, ...callId });
    }
    return events;
  }

  private result(message: Json): AgentEvent[] {
    const subtype = asString(message.subtype);
    if (message.is_error === true || subtype !== "success") {
      const reason = asString(message.result)?.trim() || subtype || "Claude run failed";
      return [{ type: "exit", code: 1, stderr: reason, timedOut: false }];
    }
    const events: AgentEvent[] = [];
    const usage = asObject(message.usage);
    if (usage) {
      events.push({
        type: "usage",
        input:
          (asNumber(usage.input_tokens) ?? 0) +
          (asNumber(usage.cache_creation_input_tokens) ?? 0) +
          (asNumber(usage.cache_read_input_tokens) ?? 0),
        output: asNumber(usage.output_tokens) ?? 0,
        cost: asNumber(message.total_cost_usd) ?? null,
      });
    }
    events.push({ type: "settled" });
    return events;
  }
}

/** One stream-json stdin line carrying a user turn, with optional images first. */
export function userMessageLine(
  text: string,
  images: { mediaType: string; data: string }[] = [],
): string {
  const content = [
    ...images.map((image) => ({
      type: "image",
      source: { type: "base64", media_type: image.mediaType, data: image.data },
    })),
    { type: "text", text },
  ];
  return JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n";
}
