/**
 * Other Zelio boards on this machine, and how to file a card on one.
 *
 * A task can need a change in two repositories — a client here and the API it
 * talks to there — and each repository runs its own board, with its own agents,
 * worktrees and AGENTS.md. A card never spans both: the planner drafts one card
 * per repository, and the card for the other one is filed on that board through
 * its own API, so its allocator, validation and live updates see it exactly as
 * if the person had typed it there.
 *
 * Boards find each other through a machine-wide registry, `~/.zelio/boards.json`
 * (or `$ZELIO_HOME/boards.json`), that every board writes itself into when it
 * starts listening. Nothing is configured: a repository whose board has run on
 * this machine is a candidate, and the person decides per task whether a card
 * goes there.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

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

/** The planner is told about this many boards at most; past it, the list is noise. */
export const MAX_LINKED_BOARDS = 5;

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

/**
 * Every other board the registry knows about whose repository still holds a
 * `.zelio/` folder. Names are folder names; a second repository with the same
 * folder name gets its parent's name in front, so a name always means one root.
 */
export function listLinkedBoards(options: {
  file: string;
  self: string;
  alive?: (pid: number) => boolean;
}): LinkedBoard[] {
  const self = canonical(options.self);
  const alive = options.alive ?? processAlive;
  const seen = new Set<string>();
  const roots: BoardEntry[] = [];
  for (const entry of readRegistry(options.file)) {
    const root = canonical(entry.root);
    if (root === self || seen.has(root)) continue;
    if (!existsSync(join(root, ".zelio"))) continue;
    seen.add(root);
    roots.push({ ...entry, root });
  }

  const names = new Map<string, number>();
  for (const entry of roots) {
    const name = basename(entry.root);
    names.set(name, (names.get(name) ?? 0) + 1);
  }

  return roots
    .map((entry) => {
      const name = basename(entry.root);
      return {
        name: (names.get(name) ?? 0) > 1 ? `${basename(dirname(entry.root))}-${name}` : name,
        root: entry.root,
        description: describeRepo(entry.root),
        port: entry.port,
        running: alive(entry.pid),
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_LINKED_BOARDS);
}

/** A linked board refused or could not be reached; `status` is what this board answers with. */
export class LinkedBoardError extends Error {
  constructor(
    readonly status: 404 | 409 | 502,
    message: string,
  ) {
    super(message);
    this.name = "LinkedBoardError";
  }
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

async function errorOf(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : `HTTP ${response.status}`;
}

/**
 * Creates the card on the other board and confirms it there, the same two
 * requests the dialog makes against its own board. The other board's token is
 * read from its `.zelio/token`, which only this machine's user can read.
 */
export async function fileOnLinkedBoard(
  board: LinkedBoard,
  ticket: Record<string, unknown>,
  fetchImpl: Fetch = (input, init) => fetch(input, init),
): Promise<{ id: string; state: string } & Record<string, unknown>> {
  if (!board.running) {
    throw new LinkedBoardError(
      409,
      `The ${board.name} board is not running. Start zelio in ${board.root} and confirm again.`,
    );
  }
  let token: string;
  try {
    token = readFileSync(join(board.root, ".zelio", "token"), "utf8").trim();
  } catch {
    throw new LinkedBoardError(409, `The ${board.name} board has no token yet.`);
  }

  const base = `http://127.0.0.1:${board.port}`;
  const headers = {
    host: `127.0.0.1:${board.port}`,
    "x-zelio-token": token,
    "content-type": "application/json",
  };
  const unreachable = (cause: unknown) =>
    new LinkedBoardError(
      502,
      `Could not reach the ${board.name} board on port ${board.port}: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );

  let created: Response;
  try {
    created = await fetchImpl(`${base}/api/tickets`, {
      method: "POST",
      headers,
      body: JSON.stringify(ticket),
    });
  } catch (cause) {
    throw unreachable(cause);
  }
  if (!created.ok) {
    throw new LinkedBoardError(
      502,
      `The ${board.name} board refused the card: ${await errorOf(created)}`,
    );
  }
  const { ticket: draft } = (await created.json()) as { ticket: { id: string } };

  let confirmed: Response;
  try {
    confirmed = await fetchImpl(`${base}/api/tickets/${encodeURIComponent(draft.id)}/confirm`, {
      method: "POST",
      headers,
      body: "{}",
    });
  } catch (cause) {
    throw unreachable(cause);
  }
  if (!confirmed.ok) {
    throw new LinkedBoardError(
      502,
      `The ${board.name} board created ${draft.id} but would not start it: ${await errorOf(confirmed)}`,
    );
  }
  const { ticket: started } = (await confirmed.json()) as {
    ticket: { id: string; state: string } & Record<string, unknown>;
  };
  return started;
}
