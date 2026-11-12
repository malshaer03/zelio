import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The files a repository uses to tell an agent how to work in it. Both are read
 * because both are common: `AGENTS.md` is the cross-harness convention, and
 * `CLAUDE.md` is the same idea from the other toolchain. A repo that has both
 * gets both, in this order.
 */
export const REPO_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

/**
 * The budget for the whole section. These files are written by hand for a
 * human, so a long one is not an error — but a prompt is not a place to paste
 * ten pages, and the run can always read the file itself. Sized to fit this
 * repo's own AGENTS.md whole, so the file that governs the board is never the
 * one that gets cut.
 */
export const MAX_INSTRUCTION_CHARS = 6_000;

export interface RepoInstructions {
  /** Files that exist, in the order they were read. */
  files: string[];
  /** Their text, bounded, with a heading per file. Empty when neither exists. */
  text: string;
  /**
   * Files that exist but the harness reads into the session itself, so their
   * text is left out here. Absent when there are none.
   */
  loadedByHarness?: string[];
}

/**
 * Read the repository's own workflow docs. A missing or empty file is normal,
 * so nothing here throws: an unreadable file is treated as absent, and a board
 * pointed at a directory that is not a repo still boots.
 *
 * Synchronous on purpose: this runs once when a run starts, two small files,
 * and a run's start path is not somewhere to introduce another await point.
 */
export function readRepoInstructions(
  root: string,
  budget = MAX_INSTRUCTION_CHARS,
  harnessLoads: readonly string[] = [],
): RepoInstructions {
  const parts: string[] = [];
  const files: string[] = [];
  const loadedByHarness: string[] = [];

  for (const name of REPO_INSTRUCTION_FILES) {
    let body: string;
    try {
      body = readFileSync(join(root, name), "utf8");
    } catch {
      continue;
    }
    if (!body.trim()) continue;
    if (harnessLoads.includes(name)) {
      loadedByHarness.push(name);
      continue;
    }
    files.push(name);
    parts.push(`### ${name}\n\n${body.trim()}`);
  }

  const loaded = loadedByHarness.length > 0 ? { loadedByHarness } : {};
  if (parts.length === 0) return { files: [], text: "", ...loaded };

  let text = parts.join("\n\n");
  if (text.length > budget) {
    // Cut on a line boundary so the tail cannot end mid-instruction.
    const cut = text.lastIndexOf("\n", budget);
    text = `${text.slice(0, cut > 0 ? cut : budget)}\n\n[truncated here: the file is longer. Read ${files.join(" or ")} in the repository for the rest.]`;
  }
  return { files, text, ...loaded };
}
