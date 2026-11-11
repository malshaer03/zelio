import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { errorText, redactCredentials, tail } from "./finish.js";
import { cleanIssueText } from "./retro.js";

const execFileAsync = promisify(execFile);

/** The repository Zelio's own issues are filed against. */
export const ZELIO_ISSUE_REPO = "malshaer03/zelio";

export const ISSUE_TITLE_MAX = 120;
export const ISSUE_BODY_MAX = 4000;

const GH_TIMEOUT_MS = 30_000;
const ERROR_TAIL_CHARS = 1_000;
const ISSUE_URL = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/issues\/\d+/;

export interface CreateIssueOptions {
  ghCommand: string;
  title: string;
  body: string;
  repo?: string;
  timeoutMs?: number;
}

/**
 * The text a person edited before it leaves the machine. Whitespace in the
 * title is folded, both fields pass the same cleaning the retro draft uses, and
 * a field that cleaning empties is null: there is nothing left to file.
 */
export function prepareIssue(title: string, body: string): { title: string; body: string } | null {
  const cleanTitle = cleanIssueText(title.replace(/\s+/g, " ").trim(), ISSUE_TITLE_MAX);
  const cleanBody = cleanIssueText(body, ISSUE_BODY_MAX);
  if (!cleanTitle || !cleanBody) return null;
  return { title: cleanTitle, body: cleanBody };
}

/**
 * Files an issue with the gh CLI. The body goes through a temp file so its
 * newlines and quoting never reach the command line. A failure is a plain Error
 * whose message is redacted and bounded; it never carries the command itself.
 */
export async function createIssue(options: CreateIssueOptions): Promise<{ url: string }> {
  const repo = options.repo ?? ZELIO_ISSUE_REPO;
  const env = { ...process.env, GH_PROMPT_DISABLED: "1" };
  const dir = await mkdtemp(join(tmpdir(), "zelio-issue-"));
  try {
    const bodyFile = join(dir, "body.md");
    await writeFile(bodyFile, options.body, "utf8");
    const { stdout } = await execFileAsync(
      options.ghCommand,
      ["issue", "create", "--repo", repo, "--title", options.title, "--body-file", bodyFile],
      { env, timeout: options.timeoutMs ?? GH_TIMEOUT_MS },
    );
    const url = issueUrlIn(String(stdout));
    if (!url) throw new Error("gh did not print an issue URL");
    return { url };
  } catch (error) {
    throw new Error(tail(redactCredentials(failureText(error)), ERROR_TAIL_CHARS), {
      cause: error,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The last line of gh's output that names an issue URL. */
function issueUrlIn(text: string): string | null {
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0; index--) {
    const match = lines[index]?.match(ISSUE_URL);
    if (match) return match[0];
  }
  return null;
}

/**
 * gh's own words when it said something. When it printed nothing, the Error
 * message of a failed spawn names the command, which includes the title, so a
 * plain reason is used instead.
 */
function failureText(error: unknown): string {
  const failed = error as { stderr?: unknown; stdout?: unknown; code?: unknown } | null;
  const said = [failed?.stdout, failed?.stderr].some(
    (value) => typeof value === "string" && value.trim().length > 0,
  );
  if (said) return errorText(error);
  if (failed?.code === "ENOENT") return "the gh command was not found";
  return "gh could not create the issue";
}
