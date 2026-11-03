import { describe, expect, it } from "vitest";

import {
  hasMentionInstruction,
  mentionInstruction,
  mentionedProfiles,
} from "../src/run/mentions.js";

describe("mentions in a comment", () => {
  it("finds known profiles at word boundaries", () => {
    expect(mentionedProfiles("@developer please explain this")).toEqual(["developer"]);
    expect(mentionedProfiles("Hey @reviewer, can you double check?")).toEqual(["reviewer"]);
    expect(mentionedProfiles("@developer and @reviewer both please")).toEqual([
      "developer",
      "reviewer",
    ]);
  });

  it("ignores people, unknown handles, and duplicates", () => {
    expect(mentionedProfiles("@user thanks")).toEqual([]);
    expect(mentionedProfiles("@ghost take a look")).toEqual([]);
    expect(mentionedProfiles("@DEVELOPER @developer")).toEqual(["developer"]);
    expect(mentionedProfiles("email me at dev@example.com")).toEqual([]);
  });

  it("only matches a whole handle", () => {
    expect(mentionedProfiles("@developer_two")).toEqual([]);
    expect(mentionedProfiles("@developer.")).toEqual(["developer"]);
  });

  it("does not treat a bare mention or a reaction as work", () => {
    expect(mentionInstruction("@developer please remove the extra X")).toBe(
      "please remove the extra X",
    );
    expect(hasMentionInstruction("@developer")).toBe(false);
    expect(hasMentionInstruction("@developer thanks!")).toBe(false);
    expect(hasMentionInstruction("@reviewer lgtm")).toBe(false);
    expect(hasMentionInstruction("@developer @reviewer")).toBe(false);
    expect(hasMentionInstruction("@developer why?")).toBe(true);
    expect(hasMentionInstruction("@reviewer please double check this PR")).toBe(true);
  });
});
