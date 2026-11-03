import { spawn } from "node:child_process";

/** A stuck harness must not make the Agents page hang forever. */
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_STDERR = 400;

export interface ModelList {
  /** Model ids as the harness printed them, one per line. */
  models: string[];
  /** Why discovery failed, when it did. The endpoint reports it, never throws. */
  error: string | null;
}

/**
 * `<harness> --list-models` prints one model id per line. A wrapper may also
 * print a table, so only the first whitespace-separated column is kept: the id
 * is the part a person can type into the model field.
 */
export function parseModelList(stdout: string): string[] {
  const seen = new Set<string>();
  for (const line of stdout.split("\n")) {
    const id = line.trim().split(/\s+/)[0] ?? "";
    if (id && !seen.has(id)) seen.add(id);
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
