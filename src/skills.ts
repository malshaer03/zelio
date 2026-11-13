/**
 * Skills are reusable guidance a person keeps on the board. This module holds
 * the field rules and the GitHub import, so the routes and the tests read the
 * same limits.
 */

export const MAX_SKILL_NAME_CHARS = 80;
export const MAX_SKILL_TEXT_CHARS = 50_000;
/** A skill file bigger than this is not guidance a run can read; refuse it. */
export const MAX_SKILL_IMPORT_CHARS = 200_000;
const IMPORT_TIMEOUT_MS = 10_000;
const MAX_IMPORT_REDIRECTS = 3;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

export function checkSkillName(value: unknown): Checked<string> {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) return { ok: false, error: "name is required" };
  if (name.length > MAX_SKILL_NAME_CHARS) {
    return { ok: false, error: `name is limited to ${MAX_SKILL_NAME_CHARS} characters` };
  }
  return { ok: true, value: name };
}

/** The text is stored as written, so an imported file keeps its own newlines. */
export function checkSkillText(value: unknown): Checked<string> {
  const text = typeof value === "string" ? value : "";
  if (!text.trim()) return { ok: false, error: "text is required" };
  if (text.length > MAX_SKILL_TEXT_CHARS) {
    return { ok: false, error: `text is limited to ${MAX_SKILL_TEXT_CHARS} characters` };
  }
  return { ok: true, value: text };
}

/** The only hosts a skill may be loaded from. Anything else is refused. */
const GITHUB_HOSTS = new Set(["github.com", "raw.githubusercontent.com"]);

export interface GithubSkillLink {
  /** The link as pasted, trimmed: what a saved skill records as its source. */
  source: string;
  /** The file's address on raw.githubusercontent.com, where its text is served. */
  rawUrl: string;
  /** Suggested name: the folder of a SKILL.md, otherwise the file name without .md. */
  name: string;
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * Turns a github.com /blob/ link or a raw.githubusercontent.com link into the
 * raw address of the file. Repository, folder and non-https links are refused
 * here, before any request leaves the server.
 */
export function githubSkillLink(input: unknown): Checked<GithubSkillLink> {
  const pasted = typeof input === "string" ? input.trim() : "";
  if (!pasted) return { ok: false, error: "paste a GitHub link to a skill file" };

  let url: URL;
  try {
    url = new URL(pasted);
  } catch {
    return { ok: false, error: "that is not a web link" };
  }
  if (url.protocol !== "https:") return { ok: false, error: "the link must start with https://" };
  if (!GITHUB_HOSTS.has(url.hostname)) {
    return {
      ok: false,
      error: "only github.com and raw.githubusercontent.com links can load a skill",
    };
  }

  // The segments stay percent-encoded: they go into the raw address as they are.
  const parts = url.pathname.split("/").filter(Boolean);
  let fileParts: string[];
  let rawParts: string[];
  if (url.hostname === "github.com") {
    // /owner/repo/blob/ref/path/to/file
    if (parts.length < 5 || parts[2] !== "blob") {
      return {
        ok: false,
        error: "link a file on GitHub (a /blob/ link), not a repository or folder",
      };
    }
    fileParts = parts.slice(4);
    rawParts = [parts[0]!, parts[1]!, parts[3]!, ...fileParts];
  } else {
    // /owner/repo/ref/path/to/file
    if (parts.length < 4) {
      return { ok: false, error: "link a file on raw.githubusercontent.com, not a folder" };
    }
    fileParts = parts.slice(3);
    rawParts = parts;
  }

  const rawUrl = `https://raw.githubusercontent.com/${rawParts.join("/")}`;
  const decoded = fileParts.map(safeDecode);
  const file = decoded[decoded.length - 1] ?? "";
  const folder = decoded.length > 1 ? decoded[decoded.length - 2]! : "";
  const stem = file.replace(/\.md$/i, "");
  const picked = /^skill$/i.test(stem) && folder ? folder : stem;
  const name =
    picked.slice(0, MAX_SKILL_NAME_CHARS).trim() || safeDecode(parts[1] ?? "") || "skill";

  return { ok: true, value: { source: pasted, rawUrl, name } };
}

export interface ImportedSkill {
  text: string;
}

/** The statuses an import answers with: missing, too large, empty, or upstream trouble. */
export type ImportStatus = 404 | 413 | 422 | 502;

/**
 * Reads the file's text from GitHub. The caller decides what to save; this only
 * fetches. Redirects are followed by hand: a hop is requested only when its
 * Location names a GitHub host, so the server never connects to any other host.
 */
export async function fetchSkillText(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<
  { ok: true; value: ImportedSkill } | { ok: false; status: ImportStatus; error: string }
> {
  let response: Response;
  let current = rawUrl;
  try {
    for (let hop = 0; ; hop += 1) {
      response = await fetchImpl(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(IMPORT_TIMEOUT_MS),
      });
      if (response.status < 300 || response.status > 399) break;

      const location = response.headers.get("location");
      if (!location || hop >= MAX_IMPORT_REDIRECTS) {
        return { ok: false, status: 502, error: "GitHub redirected that file too often" };
      }
      const next = new URL(location, current);
      if (next.protocol !== "https:" || !GITHUB_HOSTS.has(next.hostname)) {
        return {
          ok: false,
          status: 502,
          error: "GitHub sent that file somewhere other than GitHub",
        };
      }
      current = next.href;
    }
  } catch {
    return { ok: false, status: 502, error: "could not reach GitHub to load that file" };
  }

  if (response.status === 404) {
    return { ok: false, status: 404, error: "GitHub has no file at that link" };
  }
  if (!response.ok) {
    return { ok: false, status: 502, error: `GitHub answered ${response.status} for that file` };
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    return { ok: false, status: 502, error: "could not read the file from GitHub" };
  }
  if (text.length > MAX_SKILL_IMPORT_CHARS) {
    return { ok: false, status: 413, error: "that file is too large to load as a skill" };
  }
  if (!text.trim()) return { ok: false, status: 422, error: "that file is empty" };
  return { ok: true, value: { text } };
}
