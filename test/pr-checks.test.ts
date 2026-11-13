import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readPullRequestChecks } from "../src/run/pr-checks.js";

const PR_URL = "https://github.com/example/repo/pull/42";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for `gh`: fixed output and exit code, and a log of how it was asked. */
function fakeGh(script: string): { command: string; calls: () => string[] } {
  const dir = mkdtempSync(join(tmpdir(), "zelio-pr-checks-"));
  made.push(dir);
  const log = join(dir, "calls");
  const command = join(dir, "gh");
  writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\n${script}\n`);
  chmodSync(command, 0o755);
  return {
    command,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
  };
}

const CHECKS = JSON.stringify([
  { name: "lint", state: "SUCCESS", bucket: "pass", link: "https://ci.example/lint" },
  { name: "unit", state: "FAILURE", bucket: "fail", link: "https://ci.example/unit" },
  { name: "e2e", state: "IN_PROGRESS", bucket: "pending", link: "" },
  { name: "docs", state: "SKIPPED", bucket: "skipping", link: null },
]);

describe("reading the checks on a pull request", () => {
  it("names each check and sorts it into passing, failing or pending", async () => {
    const gh = fakeGh(`printf '%s\\n' '${CHECKS}'`);

    const checks = await readPullRequestChecks(tmpdir(), PR_URL, gh.command);

    expect(checks).toEqual([
      { name: "lint", state: "passing", link: "https://ci.example/lint" },
      { name: "unit", state: "failing", link: "https://ci.example/unit" },
      { name: "e2e", state: "pending", link: null },
      { name: "docs", state: "passing", link: null },
    ]);
    expect(gh.calls()).toEqual([`pr checks ${PR_URL} --json name,state,link,bucket`]);
  });

  it("keeps the list gh prints when it exits non-zero for a failing check", async () => {
    const gh = fakeGh(`printf '%s\\n' '${CHECKS}'\nexit 1`);

    const checks = await readPullRequestChecks(tmpdir(), PR_URL, gh.command);

    expect(checks?.map((check) => check.state)).toEqual([
      "passing",
      "failing",
      "pending",
      "passing",
    ]);
  });

  it("returns null when gh gives no output, so a failed read is not an empty list", async () => {
    const gh = fakeGh("echo 'no network' >&2\nexit 1");

    expect(await readPullRequestChecks(tmpdir(), PR_URL, gh.command)).toBeNull();
  });

  it("returns null when the output does not parse or a check has an unknown bucket", async () => {
    const notJson = fakeGh("printf 'not json\\n'");
    expect(await readPullRequestChecks(tmpdir(), PR_URL, notJson.command)).toBeNull();

    const unknownBucket = fakeGh(`printf '%s\\n' '[{"name":"lint","bucket":"mystery","link":""}]'`);
    expect(await readPullRequestChecks(tmpdir(), PR_URL, unknownBucket.command)).toBeNull();
  });

  it("never asks gh about a value that is not a pull request URL", async () => {
    const gh = fakeGh(`printf '%s\\n' '${CHECKS}'`);

    expect(await readPullRequestChecks(tmpdir(), "feature/checks", gh.command)).toBeNull();
    expect(await readPullRequestChecks(tmpdir(), "", gh.command)).toBeNull();
    expect(gh.calls()).toEqual([]);
  });
});
