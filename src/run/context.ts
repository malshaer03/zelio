import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import type { Ticket } from "../db/db.js";

const MAX_PACK_CHARS = 12_000;
const MAX_FILE_CHARS = 1_600;
const MAX_FILES = 6;

function command(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      timeout: 1_500,
      encoding: "utf8",
      maxBuffer: 32_000,
    }).trim();
  } catch {
    return null;
  }
}

/** Deterministic bounded brief, read only from the active ticket worktree. */
export function buildDeveloperContextPack(cwd: string, ticket: Ticket): string {
  const head = command(cwd, ["rev-parse", "HEAD"]);
  const branch = command(cwd, ["branch", "--show-current"]);
  const status = command(cwd, ["status", "--short"]);
  const root = realpathSync(cwd);
  const withinWorktree = (path: string): string | null => {
    if (isAbsolute(path) || path.split(/[\\/]/).includes("..")) return null;
    try {
      const resolved = realpathSync(`${root}/${path}`);
      const rel = relative(root, resolved);
      return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
        ? resolved
        : null;
    } catch {
      return null;
    }
  };
  const likely = ticket.likely_files.filter((path) => withinWorktree(path) !== null);
  const excerpts = likely.slice(0, MAX_FILES).map((path) => {
    try {
      const file = withinWorktree(path);
      if (!file) return null;
      const body = readFileSync(file, "utf8").slice(0, MAX_FILE_CHARS);
      return `### ${path}\n${body}${body.length === MAX_FILE_CHARS ? "\n…(excerpt truncated)" : ""}`;
    } catch {
      return null;
    }
  });
  let scripts = "Unavailable; assume no package scripts are known.";
  try {
    const manifest = withinWorktree("package.json");
    if (!manifest) throw new Error("package manifest is outside the worktree");
    const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
      scripts?: Record<string, string>;
    };
    scripts =
      Object.entries(parsed.scripts ?? {})
        .slice(0, 20)
        .map(([name, value]) => `- ${name}: ${value}`)
        .join("\n") || "No package scripts.";
  } catch {
    /* unavailable manifest is explicitly labelled */
  }
  const branchLabel =
    branch === null
      ? "unavailable (assumption: ticket branch is already selected)"
      : branch || "(detached or unborn HEAD)";
  const statusLabel =
    status === null ? "unavailable (assumption: status could not be read)" : status || "(clean)";
  const evidence = [
    `HEAD: ${head ?? "unavailable (assumption: current checkout state is usable)"}`,
    `Branch: ${branchLabel}`,
    `Git status: ${statusLabel}`,
    `Package commands:\n${scripts}`,
    `Likely-file excerpts (direct callers/tests not cheaply discoverable; inspect if needed):\n${excerpts.filter(Boolean).join("\n\n") || "No readable likely files; their contents are unknown."}`,
  ].join("\n\n");
  const pack = [
    "## Prepared repository context (bounded; evidence from this ticket worktree only)",
    `Ticket: ${ticket.title}\nGoal: ${ticket.goal}\nOut of scope: ${ticket.out_of_scope}\nAcceptance: ${ticket.acceptance}\nLikely files: ${likely.join(", ") || "not predicted"}`,
    evidence,
  ].join("\n\n");
  return pack.length > MAX_PACK_CHARS
    ? `${pack.slice(0, MAX_PACK_CHARS - 32)}\n…(context pack truncated)`
    : pack;
}
