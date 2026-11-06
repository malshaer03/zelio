/**
 * The planner's extra tools, shipped as a pi extension.
 *
 * Two kinds, both read-only. pi has no web tool of its own — its built-ins are
 * read, bash, edit, write, grep, find and ls — so looking something up has to be
 * a tool we ship: fetch a URL, and search what can be searched without an API
 * key. The third is a repo scout: a second read-only pi that answers one
 * question with cited paths, so the planner's own context stays on synthesis.
 *
 * Everything here is untrusted input. A page can say anything, and so can the
 * scout. The planner is kept read-only and has no tool that acts on the repo, so
 * the worst either can do is steer a card, which a person reads before it runs.
 */
import { scoutRepo } from "./explore.js";

/** Only these two schemes, and never a private address. */
const ALLOWED = /^https?:\/\//i;
const PRIVATE_HOST =
  /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|::1)/i;

/**
 * A browser-shaped user agent, deliberately. GitHub's search page answers a
 * custom agent with a page that has no results in it, which reads to the model
 * as "nothing exists" — the most expensive way to be wrong.
 */
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 2_000_000;

export const MAX_FETCH_CHARS = 6000;

/** A page title and the readable text under it, with the markup gone. */
export function htmlToText(html: string): string {
  const withoutHead = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ");

  const text = withoutHead
    .replace(/<(br|p|div|li|tr|h[1-6]|section|article)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

  return text
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function clip(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}\n… (${text.length - max} more characters)`;
}

function guard(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`not a URL: ${url}`);
  }
  if (!ALLOWED.test(parsed.href)) throw new Error("only http and https URLs can be fetched");
  if (PRIVATE_HOST.test(parsed.hostname)) {
    throw new Error(`${parsed.hostname} is a private address; the planner does not fetch those`);
  }
  return parsed.href;
}

/** One read-only GET, bounded in body size and in time. */
export async function httpGet(
  url: string,
  signal?: AbortSignal,
): Promise<{ url: string; contentType: string; body: string }> {
  const target = guard(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(target, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/json,text/plain,*/*" },
    });
    if (!response.ok) throw new Error(`${target} answered ${response.status}`);

    const body = clip(await response.text(), MAX_BYTES);
    return {
      url: response.url || target,
      contentType: response.headers.get("content-type") ?? "",
      body,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export interface SearchHit {
  source: string;
  title: string;
  url: string;
  note: string;
}

/**
 * GitHub's HTML search rather than its API: the API keeps refusing anonymous
 * calls from ordinary addresses and caps the rest at 60 an hour, which is
 * exactly the "found nothing" that makes a planner give up on evidence. The
 * page needs no key and no quota the person has to arrange.
 */
const NOT_A_REPO =
  /^(search|login|join|signup|features|topics|collections|about|pricing|explore|marketplace|sponsors|settings|orgs|users|notifications|new|trending|apps|site|contact)$/i;

export function parseGithubHtml(body: string): SearchHit[] {
  const seen = new Set<string>();
  const hits: SearchHit[] = [];

  for (const match of body.matchAll(/href="\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)"/g)) {
    const owner = match[1];
    const repo = match[2];
    if (!owner || !repo || NOT_A_REPO.test(owner)) continue;
    const name = `${owner}/${repo}`;
    if (seen.has(name)) continue;
    seen.add(name);
    hits.push({ source: "github", title: name, url: `https://github.com/${name}`, note: "" });
  }

  return hits;
}

/** Wikipedia: the half that answers "what is Y". */
export function parseWikipediaSearch(body: string): SearchHit[] {
  const json = JSON.parse(body) as {
    pages?: {
      key?: string;
      title?: string;
      description?: string | null;
      excerpt?: string | null;
    }[];
  };
  return (json.pages ?? []).flatMap((page) =>
    page.key && page.title
      ? [
          {
            source: "wikipedia",
            title: page.title,
            url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.key)}`,
            note: page.description ?? htmlToText(page.excerpt ?? ""),
          },
        ]
      : [],
  );
}

export function formatHits(hits: SearchHit[], limit: number): string {
  if (hits.length === 0) return "No results.";
  return hits
    .slice(0, limit)
    .map((hit) => `- [${hit.source}] ${hit.title} — ${hit.url}${hit.note ? `\n  ${hit.note}` : ""}`)
    .join("\n");
}

/** Runs one search backend; a dead backend is a missing section, not a failure. */
async function searchOne(
  build: (query: string) => string,
  parse: (body: string) => SearchHit[],
  query: string,
): Promise<SearchHit[]> {
  try {
    const { body } = await httpGet(build(query));
    return parse(body);
  } catch {
    return [];
  }
}

/**
 * GitHub matches every word, so a sentence finds nothing. The first and last
 * meaningful word is what a person would type there: "deepseek web ui dark mode
 * extension" becomes "deepseek extension".
 */
const FILLER =
  /^(how|does|do|did|the|a|an|in|on|at|to|of|for|and|or|with|their|its|it|is|are|was|were|look|at|what|why|which|that|this|from|into|by|as|be|can|should|would|do)$/i;

export function githubQuery(query: string): string {
  const words = query
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 1 && !FILLER.test(word));

  if (words.length <= 2) return words.join(" ");
  return `${words[0]} ${words[words.length - 1]}`;
}

export async function webSearch(query: string, limit: number): Promise<SearchHit[]> {
  const [github, wikipedia] = await Promise.all([
    searchOne(
      (text) =>
        `https://github.com/search?q=${encodeURIComponent(githubQuery(text))}&type=repositories`,
      parseGithubHtml,
      query,
    ),
    searchOne(
      (text) =>
        `https://en.wikipedia.org/w/rest.php/v1/search/page?q=${encodeURIComponent(text)}&limit=${limit}`,
      parseWikipediaSearch,
      query,
    ),
  ]);
  // A sentence is a bad GitHub query but a good Wikipedia one, so the two
  // half-searches run on different strings and neither is allowed to fail the
  // other.
  if (github.length === 0 && githubQuery(query) !== query.trim().toLowerCase()) {
    github.push(
      ...(await searchOne(
        (text) => `https://github.com/search?q=${encodeURIComponent(text)}&type=repositories`,
        parseGithubHtml,
        githubQuery(query),
      )),
    );
  }

  // Wikipedia's search is loose: it answers a query about a product with
  // whatever article shares a word. Keep only the hits that share one.
  const words = new Set(
    query
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2),
  );
  const relevant = wikipedia.filter((hit) => {
    const haystack = `${hit.title} ${hit.note}`.toLowerCase();
    return [...words].some((word) => haystack.includes(word));
  });

  return [...github.slice(0, limit), ...relevant.slice(0, limit)];
}

/** The shape pi expects from `registerTool`, kept local so this file needs no pi import. */
interface ToolDef {
  name: string;
  label: string;
  description: string;
  parameters: unknown;
  execute: (
    id: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{ content: { type: string; text: string }[]; details?: unknown; isError?: boolean }>;
}

const text = (value: string, details?: unknown) => ({
  content: [{ type: "text", text: value }],
  details,
});

export const tools: ToolDef[] = [
  {
    name: "web_fetch",
    label: "Fetch a URL",
    description:
      "Read a public web page or raw file as text. Use it when you know the address — a repo file, a docs page — and say where the claim comes from in your reply. Read-only, no login, no forms.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Absolute http(s) URL." },
        max_chars: {
          type: "integer",
          description: `How much text to return (default ${MAX_FETCH_CHARS}).`,
        },
      },
      required: ["url"],
    },
    async execute(_id, params, signal) {
      const url = String(params.url ?? "");
      const max = Number(params.max_chars ?? MAX_FETCH_CHARS);
      const page = await httpGet(url, signal);
      const isHtml = page.contentType.includes("html");
      const body = isHtml ? htmlToText(page.body) : page.body;

      return text(
        `Fetched ${page.url} (${page.contentType || "no content-type"})\n\n${clip(
          body,
          Number.isFinite(max) && max > 0 ? max : MAX_FETCH_CHARS,
        )}`,
        { url: page.url, contentType: page.contentType },
      );
    },
  } satisfies ToolDef,
  {
    name: "web_search",
    label: "Search the web",
    description:
      "Search GitHub repositories and Wikipedia. There is no general web index: if the answer is on a specific page you know, use web_fetch on that URL instead of searching.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for, in words." },
        limit: { type: "integer", description: "How many results per source (default 5, max 10)." },
      },
      required: ["query"],
    },
    async execute(_id, params) {
      const query = String(params.query ?? "").trim();
      if (!query) throw new Error("query is required");
      const asked = Number(params.limit ?? 5);
      const limit = Number.isFinite(asked) ? Math.min(Math.max(Math.trunc(asked), 1), 10) : 5;
      const hits = await webSearch(query, limit);

      return text(
        hits.length === 0
          ? `Nothing found for "${query}" in GitHub or Wikipedia. Try web_fetch on a URL you already know.`
          : `Results for "${query}":\n\n${formatHits(hits, limit)}`,
        { hits: hits.slice(0, limit) },
      );
    },
  } satisfies ToolDef,
  {
    name: "explore",
    label: "Explore the repo",
    description:
      "Send a read-only scout to answer one question about this repository: where a feature lives, what test covers it, how a value is stored. Use it when one answer needs several reads; it returns findings with path:line citations. It cannot change anything, run a shell, or see the board.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "What to find, in one sentence." },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Optional files or directories to start from.",
        },
      },
      required: ["question"],
    },
    async execute(_id, params, signal) {
      const question = String(params.question ?? "").trim();
      if (!question) throw new Error("question is required");
      const rawPaths = Array.isArray(params.paths) ? params.paths : [];
      const paths = rawPaths.filter((path): path is string => typeof path === "string");
      const answer = await scoutRepo({ question, paths, signal });
      return text(answer);
    },
  } satisfies ToolDef,
];

export default function registerWebTools(pi: { registerTool: (tool: ToolDef) => void }): void {
  for (const tool of tools) pi.registerTool(tool);
}
