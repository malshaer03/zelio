import type { ThinkingLevel } from "./thinking.js";
import type { AgentRun, AgentRuntime } from "./types.js";

/**
 * A one-shot, read-only question to a model in a worktree: the lead and the
 * automatic review both ask one this way. The tool list is the allow-list, so
 * the answer is all that comes back; nothing it says is applied here.
 */

/** The tools a read-only consult may use: reading and searching, never a shell. */
export const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"] as const;

export interface ReadOnlyConsultOptions {
  runtime: AgentRuntime;
  systemPrompt: string;
  thinking: ThinkingLevel;
  timeoutMs: number;
  command?: string;
  model?: string;
  /** Observe the bounded answer so far, including on timeout or stream failure. */
  onText?: (text: string) => void;
  /** Observe consult tool calls without recording their potentially large output. */
  onTool?: (tool: string, label: string) => void;
  /**
   * Told why the run did not end cleanly: it could not start, timed out, broke
   * its stream, or exited with an error. The answer itself is still returned.
   */
  onFailure?: (reason: string) => void;
}

/** A fence longer than any backtick run in the text, so the text cannot close it early. */
export function fenceFor(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** The text fenced as a block of the given language, or the placeholder when it is empty. */
export function fencedOr(text: string, language: string, placeholder: string): string[] {
  const body = text.replace(/\s+$/, "");
  if (!body.trim()) return [placeholder];
  const fence = fenceFor(body);
  return [`${fence}${language}`, body, fence];
}

/** A bulleted list, or "(none)" so an empty section still reads as checked. */
export function listed(lines: string[]): string[] {
  return lines.length > 0 ? lines.map((line) => `- ${line}`) : ["(none)"];
}

/** A trimmed string of bounded length, or null. */
export function boundedText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= min && trimmed.length <= max ? trimmed : null;
}

/** The last fenced block parsed as a JSON object, or the whole answer when the model skipped fences. */
export function lastJsonObject(text: string): Record<string, unknown> | null {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  const candidate = blocks.length > 0 ? blocks.at(-1)?.[1] : text;
  if (!candidate) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate.trim());
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/**
 * The model's whole text answer, or null. Never throws: a timeout aborts the
 * run, and a spawn failure or a broken stream resolves null, which the caller
 * treats as no answer.
 */
export async function readOnlyAnswer(
  worktreePath: string,
  packet: string,
  options: ReadOnlyConsultOptions,
): Promise<string | null> {
  const command = options.command?.trim();
  const model = options.model?.trim();

  let run: AgentRun;
  try {
    run = options.runtime.spawn(worktreePath, packet, {
      readOnly: true,
      tools: READ_ONLY_TOOLS,
      systemPrompt: options.systemPrompt,
      thinking: options.thinking,
      ...(command ? { command } : {}),
      ...(model ? { model } : {}),
    });
  } catch (error) {
    options.onFailure?.(
      `could not start: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }

  let text = "";
  const reading = (async (): Promise<"done" | "failed"> => {
    try {
      for await (const event of run.events) {
        if (event.type === "text") {
          text += event.text;
          options.onText?.(text.slice(-3000));
        }
        if (event.type === "tool_start") options.onTool?.(event.tool, event.label);
        if (event.type === "exit") {
          if (event.spawnError || (event.code !== null && event.code !== 0)) {
            const stderr = event.stderr.trim().slice(-300);
            options.onFailure?.(
              `exited with code ${event.code ?? "none"}${stderr ? `: ${stderr}` : ""}`,
            );
          }
          break;
        }
      }
      return "done";
    } catch {
      return "failed";
    }
  })();

  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), options.timeoutMs);
  });

  try {
    const outcome = await Promise.race([reading, timedOut]);
    if (outcome !== "done") {
      options.onFailure?.(
        outcome === "timeout"
          ? `timed out after ${Math.round(options.timeoutMs / 1000)}s`
          : "its output stream broke",
      );
      run.abort();
      return null;
    }
    return text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
