/**
 * The machine's registry of Zelio boards, and one line about a repository.
 *
 * Every board writes itself into `~/.zelio/boards.json` (or
 * `$ZELIO_HOME/boards.json`) when it starts listening, and removes its own row
 * when it closes. A repository attached to a board as a project repo is refused
 * while its own board runs there (see project-repos.ts): two boards must never
 * drive the same checkout.
 */
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** What a board writes about itself. */
export interface BoardEntry {
  root: string;
  port: number;
  pid: number;
  updatedAt: string;
}

/** Another board as the planner and the dialog see it. */
export interface LinkedBoard {
  /** The repository's folder name, unique among the boards listed. */
  name: string;
  root: string;
  /** One line about the repository, from its package.json or README. */
  description: string;
  port: number;
  /** True when the process that registered it is still alive. */
  running: boolean;
}

const MAX_DESCRIPTION_CHARS = 200;

export function defaultRegistryFile(): string {
  const home = process.env.ZELIO_HOME?.trim() || join(homedir(), ".zelio");
  return join(home, "boards.json");
}

function canonical(root: string): string {
  try {
    return realpathSync(resolve(root));
  } catch {
    return resolve(root);
  }
}

export function readRegistry(file: string): BoardEntry[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const boards = (raw as { boards?: unknown } | null)?.boards;
  if (!Array.isArray(boards)) return [];
  const entries: BoardEntry[] = [];
  for (const item of boards) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<BoardEntry>;
    if (typeof entry.root !== "string" || !entry.root) continue;
    if (!Number.isInteger(entry.port) || !Number.isInteger(entry.pid)) continue;
    entries.push({
      root: entry.root,
      port: entry.port!,
      pid: entry.pid!,
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
    });
  }
  return entries;
}

function writeRegistry(file: string, entries: BoardEntry[]): void {
  mkdirSync(dirname(file), { recursive: true });
  // Two boards starting together must not leave half a file for a third to read.
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ boards: entries }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

/** Upserts this board by its repository root. Never throws: a board runs without it. */
export function registerBoard(file: string, board: { root: string; port: number; pid: number }) {
  try {
    const root = canonical(board.root);
    const others = readRegistry(file).filter((entry) => canonical(entry.root) !== root);
    writeRegistry(file, [
      ...others,
      { root, port: board.port, pid: board.pid, updatedAt: new Date().toISOString() },
    ]);
  } catch {
    // Linking is a convenience; an unwritable home directory is not a failed start.
  }
}

/**
 * Forgets this board when it closes. Only its own row: another process that
 * has since registered the same repository keeps its entry.
 */
export function unregisterBoard(file: string, board: { root: string; pid: number }): void {
  try {
    const root = canonical(board.root);
    const entries = readRegistry(file);
    const kept = entries.filter(
      (entry) => !(canonical(entry.root) === root && entry.pid === board.pid),
    );
    if (kept.length !== entries.length) writeRegistry(file, kept);
  } catch {
    // Same as registering: never the reason a board fails to close.
  }
}

/**
 * The board already running in this repository, if any. Two boards in one repo
 * share `.zelio/board.json`, so they dial the same cloud socket and knock each
 * other's phone tunnel offline; the second must not start. A row whose process
 * is gone is a crash leftover and does not count.
 */
export function liveBoardFor(
  file: string,
  root: string,
  options: { selfPid?: number; alive?: (pid: number) => boolean } = {},
): BoardEntry | null {
  const alive = options.alive ?? processAlive;
  const selfPid = options.selfPid ?? process.pid;
  const target = canonical(root);
  return (
    readRegistry(file).find(
      (entry) => canonical(entry.root) === target && entry.pid !== selfPid && alive(entry.pid),
    ) ?? null
  );
}

export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function clipLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_DESCRIPTION_CHARS
    ? `${line.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`
    : line;
}

/** One line about a repository: its package description, else its README's first sentence. */
export function describeRepo(root: string): string {
  try {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      description?: unknown;
    };
    if (typeof manifest.description === "string" && manifest.description.trim()) {
      return clipLine(manifest.description);
    }
  } catch {
    // No manifest, or not JSON: try the README.
  }
  for (const name of ["README.md", "readme.md", "README"]) {
    try {
      const lines = readFileSync(join(root, name), "utf8").split("\n");
      const prose = lines.find((line) => {
        const trimmed = line.trim();
        return trimmed && !/^(#|!\[|\[!|<|```|---|===)/.test(trimmed);
      });
      if (prose) return clipLine(prose);
    } catch {
      // Next candidate.
    }
  }
  return "";
}
