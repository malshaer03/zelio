import { describe, expect, it } from "vitest";

import { pullRequestUrlIn } from "../src/run/pull-request.js";

describe("a pull request URL in comment text", () => {
  it("reads the manager's system phrasing", () => {
    expect(
      pullRequestUrlIn("Pull request opened: https://github.com/malshaer03/zelio/pull/70"),
    ).toBe("https://github.com/malshaer03/zelio/pull/70");
  });

  it("reads the PR: phrasing an agent writes in a done comment", () => {
    expect(
      pullRequestUrlIn(
        "Implemented the digest; PR: https://github.com/malshaer03/zelio-cloud/pull/3",
      ),
    ).toBe("https://github.com/malshaer03/zelio-cloud/pull/3");
  });

  it("drops the sentence's trailing punctuation", () => {
    expect(pullRequestUrlIn("PR: https://github.com/org/repo/pull/12).")).toBe(
      "https://github.com/org/repo/pull/12",
    );
  });

  it("ignores prose with no link, including a bare PR mention", () => {
    expect(pullRequestUrlIn("PR: see the thread")).toBeNull();
    expect(pullRequestUrlIn("The PR is ready for review.")).toBeNull();
    expect(pullRequestUrlIn("")).toBeNull();
  });

  it("does not treat an issue or a plain link as a pull request", () => {
    expect(pullRequestUrlIn("PR: https://github.com/org/repo/issues/12")).toBeNull();
    expect(pullRequestUrlIn("PR: https://github.com/org/repo")).toBeNull();
  });

  it("keeps a query string on the pull request link", () => {
    expect(pullRequestUrlIn("PR: https://github.com/org/repo/pull/12/files")).toBe(
      "https://github.com/org/repo/pull/12/files",
    );
  });
});
