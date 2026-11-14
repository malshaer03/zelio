import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { promisify } from "node:util";

import { MAX_FILES, readHead } from "./index.js";

/**
 * Which file imports which, and which tests cover which source file, built
 * without a model.
 *
 * The planner used to send three scouts to rediscover this on every new task:
 * where a change belongs and which tests judge it. It is a property of the
 * commit, not of the request, so it is built once per `git HEAD` and rebuilt
 * incrementally — only files whose blob changed are read again — which keeps a
 * board whose agents commit every few minutes cheap to follow.
 */
export interface CodeMap {
  head: string | null;
  built_at: string;
  duration_ms: number;
  /** Tracked path → its git blob, the key that decides whether to read it again. */
  blobs: Map<string, string>;
  /**
   * Code path → its relative import specifiers, as written. Kept unresolved so a
   * new file elsewhere never forces a re-read: resolving is in memory.
   */
  specifiers: Map<string, string[]>;
  /** Tracked path → the tracked files it imports by a relative specifier. */
  imports: Map<string, string[]>;
  /** The reverse of `imports`. */
  importedBy: Map<string, string[]>;
}

const exec = promisify(execFile);

/** A file bigger than this is generated or vendored; its imports are not the map. */
const MAX_READ_BYTES = 256 * 1024;

const CODE = /\.(?:[cm]?[jt]sx?)$/;
const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs"];
const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bexport\s+\*\s+from\s*)["'](\.{1,2}\/[^"'\n]+)["']/g;

export function isTestFile(path: string): boolean {
  return (
    /(?:^|\/)(?:test|tests|__tests__|spec)\//.test(path) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)
  );
}

export const EMPTY_CODE_MAP: CodeMap = {
  head: null,
  built_at: new Date(0).toISOString(),
  duration_ms: 0,
  blobs: new Map(),
  specifiers: new Map(),
  imports: new Map(),
  importedBy: new Map(),
};

/** `git ls-files -s`: one blob per tracked path. Null outside a git repo. */
async function stagedBlobs(root: string): Promise<Map<string, string> | null> {
  try {
    const { stdout } = await exec("git", ["-C", root, "ls-files", "-s", "-z"], {
      timeout: 10_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    const blobs = new Map<string, string>();
    for (const entry of stdout.split("\0")) {
      // `<mode> <blob> <stage>\t<path>`
      const tab = entry.indexOf("\t");
      if (tab === -1) continue;
      const [, blob] = entry.slice(0, tab).split(" ");
      if (blob) blobs.set(entry.slice(tab + 1), blob);
      if (blobs.size >= MAX_FILES) break;
    }
    return blobs;
  } catch {
    return null;
  }
}

/** The relative specifiers a source file imports, unresolved. */
export function importSpecifiers(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(SPECIFIER)) {
    if (match[1]) found.add(match[1]);
  }
  return [...found];
}

/** A specifier to a tracked file, the way TypeScript's bundler resolution finds it. */
export function resolveSpecifier(
  from: string,
  specifier: string,
  tracked: ReadonlySet<string>,
): string | null {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  const stem = base.replace(/\.(?:[cm]?js|jsx)$/, "");
  const candidates = [
    base,
    ...RESOLVE_EXTENSIONS.map((extension) => stem + extension),
    ...RESOLVE_EXTENSIONS.map((extension) => `${base}/index${extension}`),
  ];
  return candidates.find((candidate) => tracked.has(candidate)) ?? null;
}

async function readSpecifiers(root: string, path: string): Promise<string[]> {
  try {
    const text = await readFile(join(root, path), "utf8");
    return text.length > MAX_READ_BYTES ? [] : importSpecifiers(text);
  } catch {
    return [];
  }
}

function reverse(imports: Map<string, string[]>): Map<string, string[]> {
  const importedBy = new Map<string, string[]>();
  for (const [from, targets] of imports) {
    for (const target of targets) {
      const list = importedBy.get(target);
      if (list) list.push(from);
      else importedBy.set(target, [from]);
    }
  }
  return importedBy;
}

/**
 * Builds the map, reading only files whose blob changed since `previous`.
 * Every specifier is resolved again against today's tracked files, so a new or
 * deleted file elsewhere is reflected without reading anything twice.
 */
export async function buildCodeMap(root: string, previous?: CodeMap | null): Promise<CodeMap> {
  const started = Date.now();
  const [head, blobs] = await Promise.all([readHead(root), stagedBlobs(root)]);
  if (!blobs) return { ...EMPTY_CODE_MAP, head, built_at: new Date().toISOString() };

  const specifiers = new Map<string, string[]>();
  const toRead: string[] = [];
  for (const [path, blob] of blobs) {
    if (!CODE.test(path)) continue;
    const kept = previous?.blobs.get(path) === blob ? previous.specifiers.get(path) : undefined;
    if (kept) specifiers.set(path, kept);
    else toRead.push(path);
  }
  const read = await Promise.all(toRead.map((path) => readSpecifiers(root, path)));
  toRead.forEach((path, index) => specifiers.set(path, read[index] ?? []));

  const tracked = new Set(blobs.keys());
  const imports = new Map<string, string[]>();
  for (const [path, written] of specifiers) {
    const targets = written
      .map((specifier) => resolveSpecifier(path, specifier, tracked))
      .filter((target): target is string => target !== null && target !== path);
    imports.set(path, [...new Set(targets)]);
  }

  return {
    head,
    built_at: new Date().toISOString(),
    duration_ms: Date.now() - started,
    blobs,
    specifiers,
    imports,
    importedBy: reverse(imports),
  };
}

/**
 * The tests that judge a source file: test files that import it, then test
 * files named after it (`src/run/diff.ts` → `test/diff.test.ts`), which is how
 * this kind of repo usually pairs them when the test imports through a barrel.
 */
export function testsFor(map: CodeMap, path: string): string[] {
  const found = new Set((map.importedBy.get(path) ?? []).filter(isTestFile));
  const stem = posix.basename(path).replace(/\.[^.]+$/, "");
  if (stem && stem !== "index") {
    for (const candidate of map.blobs.keys()) {
      if (!isTestFile(candidate)) continue;
      const name = posix.basename(candidate).replace(/\.(?:test|spec)\.[^.]+$/, "");
      if (name === stem) found.add(candidate);
    }
  }
  return [...found].toSorted();
}
