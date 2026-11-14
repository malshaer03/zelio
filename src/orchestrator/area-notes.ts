import { createHash } from "node:crypto";
import { posix } from "node:path";

import { isTestFile, type CodeMap } from "../repo/code-map.js";
import type { ResearchFinding, ResearchQuestion } from "./types.js";

/**
 * One short note per source folder, written while the board is idle.
 *
 * Code search tells the draft which lines matched; it cannot tell it what a
 * folder is for. A scout that reads a folder once and writes 120 words about it
 * — its job, its entry points, its tests — saves the draft the reads it spends
 * orienting itself. The note is rewritten only when the folder's files change,
 * and never sooner than `AREA_NOTE_MIN_AGE_MS`, because a busy board moves
 * every few minutes and a slightly stale orientation note is still a good one.
 */
export interface AreaNote {
  /** The folder, relative to the repo root. */
  path: string;
  /** What the folder's files were when the note was written. */
  hash: string;
  head: string | null;
  note: string;
  written_at: string;
}

export interface Area {
  path: string;
  hash: string;
  files: number;
}

/** A folder with fewer source files than this is not an area worth a note. */
const MIN_AREA_FILES = 3;
/** The most folders a board keeps notes for; the biggest ones first. */
export const MAX_AREAS = 24;
/** A changed folder's note is rewritten at most this often. */
export const AREA_NOTE_MIN_AGE_MS = 12 * 60 * 60_000;
/** How many notes one draft is shown. */
export const MAX_NOTES_PER_DRAFT = 3;

/** The source folders worth a note, keyed by what their files are right now. */
export function areasOf(map: CodeMap): Area[] {
  const byFolder = new Map<string, string[]>();
  for (const path of map.imports.keys()) {
    if (isTestFile(path)) continue;
    const folder = posix.dirname(path);
    const list = byFolder.get(folder);
    if (list) list.push(path);
    else byFolder.set(folder, [path]);
  }
  return [...byFolder.entries()]
    .filter(([, paths]) => paths.length >= MIN_AREA_FILES)
    .map(([path, paths]) => ({
      path,
      files: paths.length,
      hash: createHash("sha1")
        .update(
          paths
            .toSorted()
            .map((file) => `${file}:${map.blobs.get(file) ?? ""}`)
            .join("\n"),
        )
        .digest("hex"),
    }))
    .toSorted((a, b) => b.files - a.files || a.path.localeCompare(b.path))
    .slice(0, MAX_AREAS);
}

/**
 * The next folder to write a note for: one with no note first, then one whose
 * files changed since its note, once that note is old enough to be worth the
 * model run. Null when every note is current enough.
 */
export function staleArea(areas: Area[], notes: AreaNote[], now = Date.now()): Area | null {
  const byPath = new Map(notes.map((note) => [note.path, note]));
  const missing = areas.find((area) => !byPath.has(area.path));
  if (missing) return missing;
  return (
    areas.find((area) => {
      const note = byPath.get(area.path);
      return (
        note !== undefined &&
        note.hash !== area.hash &&
        now - Date.parse(note.written_at) >= AREA_NOTE_MIN_AGE_MS
      );
    }) ?? null
  );
}

/** The one question a note's scout answers. */
export function areaQuestion(area: Area): ResearchQuestion {
  return {
    paths: [area.path],
    question: `Describe the folder ${area.path} for a planner who has not read it: what it is responsible for, its entry points, the stores, routes or commands it owns, and the test files that cover it. At most 120 words, each claim with path:line.`,
  };
}

/**
 * The notes for the folders a search placed the change in, as findings the
 * draft reads beside the search. Each says when it was written, because it is
 * orientation from an earlier commit, not evidence from this one.
 */
export function noteFindings(
  where: ResearchFinding | undefined,
  notes: AreaNote[],
): ResearchFinding[] {
  if (!where || notes.length === 0) return [];
  const folders = [
    ...new Set(
      [...where.answer.matchAll(/^- (\S+)/gm)].map((match) => posix.dirname(match[1] ?? "")),
    ),
  ];
  const byPath = new Map(notes.map((note) => [note.path, note]));
  return folders
    .map((folder) => byPath.get(folder))
    .filter((note): note is AreaNote => note !== undefined)
    .slice(0, MAX_NOTES_PER_DRAFT)
    .map((note) => ({
      question: `What ${note.path} is for (a note written in the background${
        note.head ? ` at ${note.head.slice(0, 7)}` : ""
      }; it may be out of date — cite the files, not the note)`,
      answer: note.note,
      error: null,
      durationMs: 0,
    }));
}
