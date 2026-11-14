import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { isTestFile, testsFor, type CodeMap } from "../repo/code-map.js";
import { SCOUT_MAX_ANSWER_CHARS } from "./explore.js";
import type { ResearchFinding } from "./types.js";

/**
 * The new-task reading, done by code search instead of three model scouts.
 *
 * The scouts answered the same three questions on every task — where the change
 * belongs, which tests judge it, what similar code looks like — and took ~27s
 * of model rounds to do it while the draft waited. Ranking `git grep` hits by
 * how rare each keyword is, and following the code map from a match to its
 * importers and tests, answers most of that in well under a second, with real
 * lines instead of a model's paraphrase of them.
 *
 * It cannot reason about which of two paths wins. When the matches are weak a
 * finding says so and carries an error, which gives the draft its full reading
 * budget, exactly as a failed scout did.
 */

export const SEARCH_QUESTIONS = {
  where:
    "Where does this change belong? Files and lines that match the task, and what imports them.",
  tests: "Which existing tests cover the relevant behavior and entry points?",
  related: "Related code: what the matching files build on, and the next-best matches.",
} as const;

const exec = promisify(execFile);

const MAX_KEYWORDS = 10;
const MAX_WHERE = 6;
const MAX_TESTS = 6;
const MAX_RELATED = 6;
const LINES_PER_FILE = 3;
const MAX_LINE_CHARS = 160;
/**
 * A keyword in more than this share of the repo, and in at least
 * `COMMON_FILES` files, says nothing about where the task is. The floor keeps a
 * small repo, where every word is in a quarter of the files, searchable.
 */
const COMMON_SHARE = 0.25;
const COMMON_FILES = 20;
const GREP_TIMEOUT_MS = 5_000;

/** Never worth ranking: lockfiles and generated bundles match every word. */
const EXCLUDE = [
  ":(exclude)*.lock",
  ":(exclude)pnpm-lock.yaml",
  ":(exclude)package-lock.json",
  ":(exclude)*.min.js",
  ":(exclude)*.svg",
  ":(exclude)*.map",
];

const STOPWORDS = new Set(
  `about above after again against allow also always among another anything around because been before being below between both cannot could currently does doing done down during each either else every everything first from further have having here into itself just keep like made make makes making many maybe more most much must need needs never only other otherwise over please rather really same should show shows since some something still such than that their them then there these they thing things this those though through under until upon using very want wants were what when where whether which while will with within without would your yours work works working change changes changed instead able task tasks file files code new add adds added fix fixes fixed issue issues currently right wrong better good thats dont doesnt isnt`.split(
    /\s+/,
  ),
);

/**
 * The words worth searching for. Identifiers and paths first — `planTurn`,
 * `new-task.tsx` are where a person points when they know — then the longest
 * plain words, which are the rarest.
 */
export function searchKeywords(description: string): string[] {
  const text = description.replace(/^\(new task\)\s*/i, "");
  const tokens = text.match(/[A-Za-z_][A-Za-z0-9_./-]*[A-Za-z0-9_]/g) ?? [];
  const specific: string[] = [];
  const plain: string[] = [];

  for (const token of tokens) {
    const stem =
      token.includes("/") || /\.[a-z]{1,4}$/.test(token)
        ? (token.split("/").at(-1) ?? token).replace(/\.[a-z]{1,4}$/i, "")
        : token;
    const isIdentifier = /[a-z][A-Z]|_|-|\./.test(stem) || stem !== token;
    if (isIdentifier && stem.length >= 3) specific.push(stem.toLowerCase());
    const parts = stem
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .split(/[\s_.\-/]+/)
      .map((part) => part.toLowerCase());
    for (const part of parts) {
      if (part.length < 4 || STOPWORDS.has(part) || /^\d+$/.test(part)) continue;
      plain.push(
        part.length >= 5 && part.endsWith("s") && !part.endsWith("ss") ? part.slice(0, -1) : part,
      );
    }
  }

  const ordered = [...new Set([...specific, ...plain.toSorted((a, b) => b.length - a.length)])];
  return ordered.slice(0, MAX_KEYWORDS);
}

/**
 * Phrases that name a file: "the new task modal" is `new-task.tsx` even though
 * "new" and "task" are too common to search for alone. Adjacent words, joined
 * the way paths join them, kept only when a tracked path really contains them.
 */
export function pathKeywords(description: string, paths: Iterable<string>): string[] {
  const words =
    description
      .replace(/^\(new task\)\s*/i, "")
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? [];
  const phrases = new Set<string>();
  for (let index = 0; index + 1 < words.length; index += 1) {
    const pair = [words[index], words[index + 1]];
    phrases.add(pair.join("-"));
    phrases.add(pair.join("_"));
    if (index + 2 < words.length) phrases.add([...pair, words[index + 2]].join("-"));
  }
  const lowered = [...paths].map((path) => path.toLowerCase());
  return [...phrases].filter(
    (phrase) => phrase.length >= 6 && lowered.some((path) => path.includes(phrase)),
  );
}

interface Hit {
  path: string;
  score: number;
  matched: Set<string>;
}

/**
 * How much a match on this keyword says: squared inverse document frequency, so
 * one hit on a word three files use outweighs a file that mentions five words
 * every component uses ("button", "click", "icon").
 */
function rarity(total: number, files: number): number {
  return Math.log(1 + total / Math.max(1, files)) ** 2;
}

async function grep(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("git", ["-C", root, "grep", "-I", "-i", "-F", ...args], {
      timeout: GREP_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    // `git grep` exits 1 when nothing matched; that is an answer, not a failure.
    const code = (error as { code?: unknown }).code;
    if (code === 1) return "";
    throw error;
  }
}

interface Ranking {
  hits: Hit[];
  /** Each searched keyword's weight, so a quoted line is chosen by what it says. */
  weights: Map<string, number>;
}

/** Files per keyword, weighted by how rare the keyword is in this repo. */
async function rank(
  root: string,
  keywords: string[],
  phrases: string[],
  paths: readonly string[],
): Promise<Ranking> {
  const total = Math.max(1, paths.length);
  const counts = await Promise.all(
    keywords.map(async (keyword) => {
      const out = await grep(root, ["-c", "-e", keyword, "--", ".", ...EXCLUDE]);
      const files = new Map<string, number>();
      for (const line of out.split("\n")) {
        const colon = line.lastIndexOf(":");
        if (colon <= 0) continue;
        files.set(line.slice(0, colon), Number(line.slice(colon + 1)) || 0);
      }
      return { keyword, files };
    }),
  );

  const common = (files: number) => files > total * COMMON_SHARE && files >= COMMON_FILES;
  const usable = counts.filter(
    ({ files }) => files.size > 0 && (!common(files.size) || counts.length === 1),
  );
  const hits = new Map<string, Hit>();
  const hit = (path: string) => {
    const found = hits.get(path) ?? { path, score: 0, matched: new Set<string>() };
    hits.set(path, found);
    return found;
  };
  const weights = new Map<string, number>();
  for (const { keyword, files } of usable) {
    const weight = rarity(total, files.size);
    weights.set(keyword, weight);
    for (const [path, count] of files) {
      const found = hit(path);
      found.score += weight * (1 + Math.log(Math.max(1, count)));
      if (path.toLowerCase().includes(keyword)) found.score += weight * 1.5;
      found.matched.add(keyword);
    }
  }
  for (const phrase of phrases) {
    const named = paths.filter((path) => path.toLowerCase().includes(phrase));
    const weight = rarity(total, named.length) * 1.5;
    for (const path of named) {
      const found = hit(path);
      found.score += weight;
      found.matched.add(phrase);
    }
  }

  // Coverage still counts — a file matching three rare words beats one matching
  // one — but softly, so breadth across common words cannot outrank rarity.
  const used = Math.max(1, usable.length + phrases.length);
  const ranked = [...hits.values()]
    .map((found) => {
      const prose = /\.(?:md|mdx|txt)$/i.test(found.path) ? 0.5 : 1;
      return { ...found, score: found.score * Math.sqrt(found.matched.size / used) * prose };
    })
    .toSorted((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return { hits: ranked, weights };
}

interface Line {
  line: number;
  text: string;
  /** The summed weight of the keywords on this line. */
  weight: number;
}

/** The matching lines of a few files, in one `git grep`. */
async function matchingLines(
  root: string,
  weights: ReadonlyMap<string, number>,
  paths: string[],
): Promise<Map<string, Line[]>> {
  const lines = new Map<string, Line[]>();
  const keywords = [...weights.keys()];
  if (paths.length === 0 || keywords.length === 0) return lines;
  const out = await grep(root, [
    "-n",
    ...keywords.flatMap((keyword) => ["-e", keyword]),
    "--",
    ...paths,
  ]);
  for (const row of out.split("\n")) {
    const match = /^(.+?):(\d+):(.*)$/.exec(row);
    if (!match) continue;
    const [, path, number, text] = match as unknown as [string, string, string, string];
    const lower = text.toLowerCase();
    const matched: Line = {
      line: Number(number),
      text: text.trim().slice(0, MAX_LINE_CHARS),
      weight: keywords
        .filter((keyword) => lower.includes(keyword))
        .reduce((sum, keyword) => sum + (weights.get(keyword) ?? 0), 0),
    };
    const list = lines.get(path);
    if (list) list.push(matched);
    else lines.set(path, [matched]);
  }
  return lines;
}

/** The best few lines of a file: the rarest words first, test names favoured in a test. */
function bestLines(path: string, lines: Line[] | undefined): Line[] {
  if (!lines) return [];
  const test = isTestFile(path);
  const score = (line: Line) =>
    line.weight * (test && /\b(?:it|test|describe)\(/.test(line.text) ? 1.5 : 1);
  return lines
    .toSorted((a, b) => score(b) - score(a) || a.line - b.line)
    .slice(0, LINES_PER_FILE)
    .toSorted((a, b) => a.line - b.line);
}

function entry(path: string, note: string, lines: Map<string, Line[]>): string {
  const quoted = bestLines(path, lines.get(path)).map(
    (line) => `  ${path}:${line.line}: ${line.text}`,
  );
  return [`- ${path}${note ? ` (${note})` : ""}`, ...quoted].join("\n");
}

function clip(answer: string): string {
  return answer.length > SCOUT_MAX_ANSWER_CHARS ? answer.slice(0, SCOUT_MAX_ANSWER_CHARS) : answer;
}

function shortList(paths: string[], limit = 3): string {
  const shown = paths.slice(0, limit).join(", ");
  return paths.length > limit ? `${shown}, +${paths.length - limit} more` : shown;
}

export interface SearchOptions {
  root: string;
  map: CodeMap;
}

/** Never rejects: a search that cannot run is three findings that say why. */
export async function searchRepo(
  description: string,
  options: SearchOptions,
): Promise<ResearchFinding[]> {
  const started = Date.now();
  const finding = (question: string, answer: string, error: string | null): ResearchFinding => ({
    question,
    answer: clip(answer),
    error,
    durationMs: Date.now() - started,
  });
  const failed = (error: string) => [
    finding(SEARCH_QUESTIONS.where, "", error),
    finding(SEARCH_QUESTIONS.tests, "", error),
    finding(SEARCH_QUESTIONS.related, "", error),
  ];

  const paths = [...options.map.blobs.keys()];
  const keywords = searchKeywords(description);
  const phrases = pathKeywords(description, paths);
  if (keywords.length === 0 && phrases.length === 0) {
    return failed("the description has no searchable words");
  }

  let ranking: Ranking;
  try {
    ranking = await rank(options.root, keywords, phrases, paths);
  } catch (error) {
    return failed(`code search failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { hits, weights } = ranking;

  const sources = hits.filter((hit) => !isTestFile(hit.path));
  const where = sources.slice(0, MAX_WHERE);
  const strongest = where[0]?.matched.size ?? 0;
  const weak = where.length === 0 || strongest < Math.min(2, keywords.length + phrases.length);

  const listed = new Set(where.map((hit) => hit.path));
  const mapped = where.slice(0, 4).flatMap((hit) => testsFor(options.map, hit.path));
  const rankedTests = hits.filter((hit) => isTestFile(hit.path)).map((hit) => hit.path);
  const tests = [
    ...new Set([...mapped.filter((path) => rankedTests.includes(path)), ...mapped, ...rankedTests]),
  ].slice(0, MAX_TESTS);

  const neighbours = where
    .slice(0, 3)
    .flatMap((hit) => [
      ...(options.map.imports.get(hit.path) ?? []),
      ...(options.map.importedBy.get(hit.path) ?? []).filter((path) => !isTestFile(path)),
    ]);
  const related = [
    ...new Set([...sources.slice(MAX_WHERE, MAX_WHERE + 3).map((hit) => hit.path), ...neighbours]),
  ]
    .filter((path) => !listed.has(path))
    .slice(0, MAX_RELATED);

  let lines: Map<string, Line[]>;
  try {
    lines = await matchingLines(options.root, weights, [...listed, ...tests, ...related]);
  } catch {
    lines = new Map();
  }

  const searched = `Searched for: ${[...keywords, ...phrases].join(", ")}.`;
  const whereAnswer = where
    .map((hit) => {
      const importers = (options.map.importedBy.get(hit.path) ?? []).filter(
        (path) => !isTestFile(path),
      );
      const note = [
        `matches ${[...hit.matched].join(", ")}`,
        importers.length > 0 ? `imported by ${shortList(importers)}` : "",
      ]
        .filter(Boolean)
        .join("; ");
      return entry(hit.path, note, lines);
    })
    .join("\n");
  const testsAnswer = tests
    .map((path) => {
      const covers = where.filter((hit) => testsFor(options.map, hit.path).includes(path));
      return entry(
        path,
        covers.length > 0
          ? `covers ${shortList(
              covers.map((hit) => hit.path),
              2,
            )}`
          : "matches the task",
        lines,
      );
    })
    .join("\n");
  const relatedAnswer = related
    .map((path) => {
      const via = where.find(
        (hit) =>
          (options.map.imports.get(hit.path) ?? []).includes(path) ||
          (options.map.importedBy.get(hit.path) ?? []).includes(path),
      );
      const note = via
        ? (options.map.imports.get(via.path) ?? []).includes(path)
          ? `imported by ${via.path}`
          : `imports ${via.path}`
        : "next-best match";
      return entry(path, note, lines);
    })
    .join("\n");

  return [
    weak
      ? finding(
          SEARCH_QUESTIONS.where,
          whereAnswer ? `${searched}\n${whereAnswer}` : searched,
          "code search found no file matching more than one keyword; read the repo to place the change",
        )
      : finding(SEARCH_QUESTIONS.where, `${searched}\n${whereAnswer}`, null),
    // No test and nothing related are answers, not holes: only a weak placement
    // sends the draft back to read the repo itself.
    finding(
      SEARCH_QUESTIONS.tests,
      testsAnswer ||
        "No test file imports the files above or matches the task's words; the card will need a new test file.",
      null,
    ),
    finding(SEARCH_QUESTIONS.related, relatedAnswer || "Nothing beyond the files above.", null),
  ];
}
