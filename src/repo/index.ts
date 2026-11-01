import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

/**
 * A cheap map of the repo, built without a model.
 *
 * The orchestrator used to spend 20-30s globbing the repo on every message.
 * Nothing about that needs an LLM: the file list, the manifests and the README
 * are reads, and they are the same on the second message as on the first. The
 * result is cached against `git HEAD`, so turn two is warm.
 *
 * Deliberately not included: symbols, imports, a semantic index. Those go stale
 * in ways a file list does not, and they cost more than they save on a repo of
 * this size.
 */
export interface RepoIndex {
  /** The repository's directory name, or the root's name outside a git repo. */
  name: string;
  /** `git rev-parse HEAD`, or null outside a git repo. */
  head: string | null;
  indexed_at: string;
  duration_ms: number;
  /** Every tracked path, capped — enough to plan against, cheap to keep. */
  file_count: number;
  truncated: boolean;
  files: string[];
  /** Files per top-level directory, biggest first. */
  dirs: { path: string; files: number }[];
  package: { name: string; scripts: Record<string, string>; deps: string[] } | null;
  readme: string | null;
}

export const MAX_FILES = 5000;
const MAX_README = 2000;
const MAX_WALK_DEPTH = 5;

/** Noise that would swamp the map without telling the planner anything. */
const SKIP = new Set([
  "node_modules",
  ".git",
  ".zelio",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "vendor",
]);

const exec = promisify(execFile);

export async function readHead(root: string): Promise<string | null> {
  try {
    const { stdout } = await exec("git", ["-C", root, "rev-parse", "HEAD"], { timeout: 3000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * The name people use for the repo: the directory holding its git object
 * database. The common dir rather than the worktree root, so a linked worktree
 * still reports the checkout the person opened, not `T-...`.
 */
export async function readRepoName(root: string): Promise<string> {
  try {
    const { stdout } = await exec("git", ["-C", root, "rev-parse", "--git-common-dir"], {
      timeout: 3000,
    });
    const common = resolve(root, stdout.trim());
    const name = basename(common);
    if (name === ".git") {
      const parent = basename(dirname(common));
      if (parent) return parent;
    }
    return name.replace(/\.git$/, "") || basename(resolve(root));
  } catch {
    return basename(resolve(root));
  }
}

/** Tracked files, so `.gitignore` decides what is worth reading. */
async function gitFiles(root: string): Promise<string[] | null> {
  try {
    const { stdout } = await exec("git", ["-C", root, "ls-files", "-z"], {
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

/** Used when there is no git (or it is not installed). Bounded, and skips noise. */
async function walk(root: string, dir = "", depth = 0, found: string[] = []): Promise<string[]> {
  if (found.length >= MAX_FILES || depth > MAX_WALK_DEPTH) return found;

  const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (found.length >= MAX_FILES) break;
    if (entry.isSymbolicLink()) continue;
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      // Sequential on purpose: the walk is bounded and one directory at a time
      // is easier to reason about than a fan-out.
      // oxlint-disable-next-line no-await-in-loop
      if (!SKIP.has(entry.name) && !entry.name.startsWith(".")) {
        // oxlint-disable-next-line no-await-in-loop
        await walk(root, path, depth + 1, found);
      }
    } else if (entry.isFile()) {
      found.push(path);
    }
  }
  return found;
}

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function readText(path: string, limit: number): Promise<string | null> {
  try {
    return (await readFile(path, "utf8")).slice(0, limit);
  } catch {
    return null;
  }
}

function topDirs(files: string[]): { path: string; files: number }[] {
  const counts = new Map<string, number>();
  for (const file of files) {
    const slash = file.indexOf("/");
    const top = slash === -1 ? "(root)" : file.slice(0, slash);
    counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([path, count]) => ({ path, files: count }))
    .toSorted((a, b) => b.files - a.files || a.path.localeCompare(b.path));
}

export async function buildIndex(root: string): Promise<RepoIndex> {
  const started = Date.now();

  const [name, head, tracked, pkg] = await Promise.all([
    readRepoName(root),
    readHead(root),
    gitFiles(root),
    readJson(join(root, "package.json")),
  ]);

  const listed = tracked ?? (await walk(root));
  const files = listed.slice(0, MAX_FILES).toSorted();
  const readme =
    (await readText(join(root, "README.md"), MAX_README)) ??
    (await readText(join(root, "readme.md"), MAX_README));

  const scripts = (pkg?.scripts ?? {}) as Record<string, unknown>;
  const deps = ["dependencies", "devDependencies"].flatMap((field) =>
    Object.keys((pkg?.[field] ?? {}) as Record<string, unknown>),
  );

  return {
    name,
    head,
    indexed_at: new Date().toISOString(),
    duration_ms: Date.now() - started,
    file_count: listed.length,
    truncated: listed.length > MAX_FILES,
    files,
    dirs: topDirs(listed),
    package:
      pkg === null
        ? null
        : {
            name: String(pkg.name ?? ""),
            scripts: Object.fromEntries(
              Object.entries(scripts)
                .filter((entry): entry is [string, string] => typeof entry[1] === "string")
                .slice(0, 20),
            ),
            deps: [...new Set(deps)].slice(0, 40),
          },
    readme,
  };
}

/**
 * The brief handed to the planner in place of a repo tour. Budgeted: about
 * 1.2k tokens, which is cheaper than three greps and arrives in one turn.
 */
export function renderBrief(index: RepoIndex, perDir = 12): string {
  const lines: string[] = [];

  const title = index.package?.name ? `${index.package.name} ` : "";
  lines.push(
    `Repo index for ${title}(${index.file_count} tracked files${index.truncated ? ", list truncated" : ""})`,
  );

  const scripts = Object.entries(index.package?.scripts ?? {});
  if (scripts.length > 0) {
    lines.push(`Scripts: ${scripts.map(([name, command]) => `${name}="${command}"`).join(", ")}`);
  }
  if (index.package?.deps.length) {
    lines.push(`Dependencies: ${index.package.deps.join(", ")}`);
  }

  lines.push("Files by directory:");
  for (const dir of index.dirs.slice(0, 12)) {
    const inside =
      dir.path === "(root)"
        ? index.files.filter((file) => !file.includes("/"))
        : index.files.filter((file) => file.startsWith(`${dir.path}/`));
    const shown = inside.slice(0, perDir).join(", ");
    const rest = inside.length - Math.min(inside.length, perDir);
    lines.push(`  ${dir.path}: ${shown}${rest > 0 ? ` … +${rest} more` : ""}`);
  }

  if (index.readme) {
    lines.push(`README (first ${Math.min(index.readme.length, 800)} chars):`);
    lines.push(index.readme.slice(0, 800).trim());
  }

  return lines.join("\n");
}
