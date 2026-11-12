import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

/** A stuck harness must not make the Agents page hang forever. */
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_STDERR = 400;

export interface ModelList {
  /** Selectable model IDs; Pi table rows become provider/model references. */
  models: string[];
  /** Why discovery failed, when it did. The endpoint reports it, never throws. */
  error: string | null;
}

/** A model ID is an identifier, never prompt text; slash segments are optional for Codex IDs. */
export function isModelId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 200 &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/.test(value)
  );
}

/**
 * Pi prints a provider/model table, not a list of bare IDs. Keep both columns
 * so models from the same provider remain distinct and --model selects the
 * intended provider. Custom wrappers may still print IDs in the first column.
 */
export function parseModelList(stdout: string): string[] {
  const lines = stripVTControlCharacters(stdout)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.some((line) => /^No models (?:available|matching)\b/.test(line))) return [];

  const header = lines.findIndex((line) => /^provider\s+model(?:\s|$)/.test(line));
  const seen = new Set<string>();
  for (const line of header < 0 ? lines : lines.slice(header + 1)) {
    const [first, model] = line.split(/\s+/);
    if (!first) continue;
    if (header >= 0) {
      if (model) seen.add(`${first}/${model}`);
    } else {
      seen.add(first);
    }
  }
  return [...seen];
}

/**
 * Asks one harness which models it knows. Every failure — no such command, a
 * non-zero exit, a timeout — becomes an `error` string, because the caller is a
 * page that has to keep working with a free-text model field.
 */
export function listAgentModels(
  command: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<ModelList> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let child: ReturnType<typeof spawn>;

    const finish = (result: ModelList) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    try {
      child = spawn(command, ["--list-models"], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "the harness could not start";
      resolve({ models: [], error: `${command}: ${message}` });
      return;
    }

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ models: [], error: `${command} --list-models timed out` });
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR);
    });

    child.on("error", (cause) => {
      finish({ models: [], error: `${command}: ${cause.message}` });
    });

    child.on("close", (code) => {
      if (code === 0) {
        finish({ models: parseModelList(stdout), error: null });
        return;
      }
      const detail = stderr.trim().replace(/\s+/g, " ");
      finish({
        models: [],
        error: `${command} --list-models exited ${code ?? "without a code"}${
          detail ? `: ${detail}` : ""
        }`,
      });
    });
  });
}
