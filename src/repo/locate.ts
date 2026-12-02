import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

/**
 * Where a board's repository is, decided before anything is written: setup puts
 * `.zelio/` in the root, the registry keys on it, and login sends the browser to
 * that board. Plain file reads, no `git` process, so a folder listing stays fast.
 */

/** Folders never listed or searched: dependencies, build output, dotfolders. */
const SKIPPED = new Set(["node_modules", "dist", "build", "target", "vendor", "Library"]);

/** A folder with more entries than this is listed, not searched for nested repos. */
const SCAN_CAP = 400;

export interface FolderEntry {
  name: string;
  path: string;
  /** `<path>/.git` exists, as a folder (a clone) or a file (a worktree or submodule). */
  repo: boolean;
  /** The checked-out branch of a repo, or null when detached, a worktree, or not a repo. */
  branch: string | null;
  /** A repo with no commit yet: a `git init` that was likely a mistake. */
  empty: boolean;
  /** Repos inside this folder, one or two levels down, not counting submodules. */
  reposInside: number;
}

export type BoardRootResult =
  | { kind: "repo"; root: string }
  | { kind: "none"; dir: string }
  | { kind: "nested"; root: string; nested: FolderEntry[] };

export function isRepo(dir: string): boolean {
  return existsSync(join(dir, ".git"));
}

/** The nearest folder at or above `start` that holds a `.git`, or null. */
export function findRepoRoot(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    if (isRepo(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function gitDir(repo: string): string | null {
  const dotGit = join(repo, ".git");
  try {
    return statSync(dotGit).isDirectory() ? dotGit : null;
  } catch {
    return null;
  }
}

/** The branch HEAD names, or null for a detached HEAD or a `.git` file. */
export function readBranch(repo: string): string | null {
  const dir = gitDir(repo);
  if (!dir) return null;
  try {
    const head = readFileSync(join(dir, "HEAD"), "utf8").trim();
    const match = /^ref: refs\/heads\/(.+)$/.exec(head);
    return match ? match[1]! : null;
  } catch {
    return null;
  }
}

/**
 * True when HEAD points at a commit. A worktree or submodule (`.git` file) is
 * taken to have one: it was made from a commit.
 */
export function hasCommits(repo: string): boolean {
  const dir = gitDir(repo);
  if (!dir) return isRepo(repo);
  let head: string;
  try {
    head = readFileSync(join(dir, "HEAD"), "utf8").trim();
  } catch {
    return false;
  }
  const match = /^ref: (.+)$/.exec(head);
  if (!match) return /^[0-9a-f]{40,64}$/.test(head);
  const ref = match[1]!;
  if (existsSync(join(dir, ref))) return true;
  try {
    return readFileSync(join(dir, "packed-refs"), "utf8")
      .split("\n")
      .some((line) => line.endsWith(` ${ref}`));
  } catch {
    return false;
  }
}

/** Absolute paths of the submodules a repo's `.gitmodules` declares. */
function submodulePaths(repo: string): Set<string> {
  const paths = new Set<string>();
  try {
    for (const line of readFileSync(join(repo, ".gitmodules"), "utf8").split("\n")) {
      const match = /^\s*path\s*=\s*(.+?)\s*$/.exec(line);
      if (match) paths.add(resolve(repo, match[1]!));
    }
  } catch {
    // No .gitmodules: no submodules.
  }
  return paths;
}

function childFolders(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .filter((name) => !SKIPPED.has(name));
  } catch {
    return [];
  }
  return names.toSorted((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/**
 * Repos one or two levels below `dir`. A repo found is not searched further, and
 * the paths in `exclude` (submodules) are skipped.
 */
function reposBelow(dir: string, exclude: Set<string>, depth = 2): string[] {
  const children = childFolders(dir);
  if (children.length > SCAN_CAP) return [];
  const found: string[] = [];
  for (const name of children) {
    const path = join(dir, name);
    if (exclude.has(path)) continue;
    if (isRepo(path)) found.push(path);
    else if (depth > 1) found.push(...reposBelow(path, exclude, depth - 1));
  }
  return found;
}

function describe(path: string, exclude: Set<string> = new Set()): FolderEntry {
  const repo = isRepo(path);
  const skip = repo ? new Set([...exclude, ...submodulePaths(path)]) : exclude;
  return {
    name: basename(path),
    path,
    repo,
    branch: repo ? readBranch(path) : null,
    empty: repo ? !hasCommits(path) : false,
    reposInside: reposBelow(path, skip).length,
  };
}

/** The folders inside `dir`, each marked as a repo or not, sorted by name. */
export function listFolder(dir: string): FolderEntry[] {
  return childFolders(dir).map((name) => describe(join(dir, name)));
}

/** Repos nested inside `root`'s tree that are not its submodules. */
export function nestedRepos(root: string): FolderEntry[] {
  return reposBelow(root, submodulePaths(root)).map((path) => describe(path));
}

/**
 * Which repository a board started in `cwd` belongs to. Inside a repo it is the
 * repo's root, even from a subfolder. A repo that holds other repos that are not
 * its submodules is not trusted: a stray `git init` in a projects folder looks
 * exactly like that, so the person is asked. Once a board lives there
 * (`.zelio/` exists) it was chosen, and is not asked about again.
 */
export function resolveBoardRoot(cwd: string): BoardRootResult {
  const root = findRepoRoot(cwd);
  if (!root) return { kind: "none", dir: resolve(cwd) };
  if (existsSync(join(root, ".zelio"))) return { kind: "repo", root };
  const nested = nestedRepos(root);
  if (nested.length > 0) return { kind: "nested", root, nested };
  return { kind: "repo", root };
}

/** `~/a/b` for a path under the home folder, the path as given otherwise. */
export function tildePath(path: string, home = process.env.HOME ?? ""): string {
  if (!home) return path;
  const rel = relative(home, path);
  if (rel === "") return "~";
  if (rel.startsWith("..") || rel.startsWith(sep) || resolve(home, rel) !== path) return path;
  return `~${sep}${rel}`;
}
