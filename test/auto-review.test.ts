import { describe, expect, it } from "vitest";

import {
  AUTO_REVIEW_PROMPT,
  TEST_REVIEW_PROMPT,
  consultReviewer,
  readReviewVerdict,
  reviewPacket,
  type ReviewInput,
} from "../src/run/auto-review.js";
import { READ_ONLY_TOOLS } from "../src/run/consult.js";
import type { AgentEvent, AgentRuntime, AgentSpawnOptions } from "../src/run/types.js";

const fenced = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";

const input: ReviewInput = {
  ticketId: "T-7",
  title: "Combine planner model and effort in one dropdown",
  goal: "One compact control picks the planner model and effort.",
  outOfScope: "Drafted-card controls.",
  acceptance: "One footer control opens a menu with the model, an effort choice and other models.",
  context: [
    "Original user intent: (new task) i want them in one dropdown. something like the second img",
    "Planner decision: person chose the footer controls",
  ],
  screenshots: ["/repo/.zelio/attachments/a.png", "/repo/.zelio/attachments/b.png"],
  plan: "## Invariants\nKeep retry behavior stable.",
  diff: '+ <div className="border">',
  diffBase: "abc1234",
  round: 1,
  earlier: [],
  worktreePath: "/tmp/worktree-7",
};

describe("reviewPacket", () => {
  it("leads with the person's words and screenshots, then the card and the diff", () => {
    const packet = reviewPacket(input);
    expect(packet).toContain("Ticket T-7: Combine planner model and effort in one dropdown");
    expect(packet).toContain("This is automatic review 1 on this ticket.");
    expect(packet).toContain(
      "- Original user intent: (new task) i want them in one dropdown. something like the second img",
    );
    expect(packet).toContain(
      "Screenshots the person attached (open each one):\n- /repo/.zelio/attachments/a.png\n- /repo/.zelio/attachments/b.png",
    );
    expect(packet).toContain("Acceptance:\nOne footer control opens a menu");
    expect(packet).toContain("Keep retry behavior stable.");
    expect(packet).toContain(
      "Reviewed against abc1234: `git diff abc1234...HEAD`. Lines that came from the base branch are not this ticket's change.",
    );
    expect(packet).toContain('```diff\n+ <div className="border">\n```');
    expect(packet.indexOf("Original user intent")).toBeLessThan(packet.indexOf("Acceptance:"));
    expect(packet).not.toContain("Your earlier findings");
  });

  it("says when there are no screenshots or no changes", () => {
    const packet = reviewPacket({ ...input, screenshots: [], diff: "" });
    expect(packet).toContain("Screenshots the person attached (open each one):\n(none)");
    expect(packet).toContain("The change:\n(no changes)");
  });

  it("omits the review base when the caller does not know it", () => {
    const packet = reviewPacket({ ...input, diffBase: null });
    expect(packet).not.toContain("Reviewed against");
  });

  it("lists earlier findings on a later round, clipped", () => {
    const packet = reviewPacket({
      ...input,
      round: 2,
      earlier: ["Each picker still opens its own menu.", "y".repeat(2500)],
    });
    expect(packet).toContain(
      "Your earlier findings on this ticket (the developer was sent back with them):\n1.\nEach picker still opens its own menu.\n2.",
    );
    expect(packet).toContain(`${"y".repeat(2000)}…`);
    expect(packet).not.toContain("y".repeat(2001));
  });
});

describe("readReviewVerdict", () => {
  it("reads a pass and a changes verdict", () => {
    expect(readReviewVerdict(fenced({ verdict: "pass", summary: "One menu, as asked." }))).toEqual({
      verdict: "pass",
      summary: "One menu, as asked.",
    });
    expect(
      readReviewVerdict(fenced({ verdict: "changes", findings: "Two menus remain." })),
    ).toEqual({ verdict: "changes", findings: "Two menus remain." });
  });

  it("rejects an unknown verdict, an empty field and prose", () => {
    expect(readReviewVerdict(fenced({ verdict: "approve", summary: "ok" }))).toBeNull();
    expect(readReviewVerdict(fenced({ verdict: "changes", findings: "  " }))).toBeNull();
    expect(readReviewVerdict(fenced({ verdict: "pass" }))).toBeNull();
    expect(readReviewVerdict("Looks good to me.")).toBeNull();
  });

  it("tells the reviewer to judge the request, open screenshots and not nitpick", () => {
    expect(AUTO_REVIEW_PROMPT).toContain("find every writer of that value");
    expect(AUTO_REVIEW_PROMPT).toContain("Read the code to see what they built");
    expect(AUTO_REVIEW_PROMPT).toContain(
      "introduced by this change, not already on the base branch",
    );
    expect(AUTO_REVIEW_PROMPT).toContain("If you are not sure an issue is real, leave it out");
    expect(AUTO_REVIEW_PROMPT).toContain("Name only the ones still open");
    expect(AUTO_REVIEW_PROMPT).toContain("changes the cause the code shows, not only the symptom");
    expect(AUTO_REVIEW_PROMPT).toContain("does this change give the person what they asked for?");
    expect(AUTO_REVIEW_PROMPT).toContain("Open every screenshot before you judge");
    expect(AUTO_REVIEW_PROMPT).toContain("are not reasons to send it back");
    // The board reviews before it commits, so new files are names in the diff.
    expect(AUTO_REVIEW_PROMPT).toContain('on its "Untracked:" line: open it');
  });
});

function fakeRuntime(mode: "answer" | "hang" | "fail", text = "") {
  const spawns: { cwd: string; prompt: string; options: AgentSpawnOptions | undefined }[] = [];
  const runtime: AgentRuntime = {
    spawn(cwd, prompt, options) {
      spawns.push({ cwd, prompt, options });
      let aborted = false;
      return {
        get aborted() {
          return aborted;
        },
        abort() {
          aborted = true;
        },
        events: (async function* (): AsyncGenerator<AgentEvent> {
          if (mode === "hang") {
            await new Promise<void>(() => {});
            return;
          }
          yield { type: "text", text };
          if (mode === "fail") {
            yield { type: "exit", code: 1, stderr: "API Error: 529 overloaded", timedOut: false };
            return;
          }
          yield { type: "exit", code: 0, stderr: "", timedOut: false };
        })(),
      };
    },
  };
  return { runtime, spawns };
}

describe("the test review and the narrowed final review", () => {
  it("frames a tests-only review as such and labels the diff as the tests", () => {
    const packet = reviewPacket({ ...input, focus: "tests" });
    expect(packet).toContain("This is test review 1 on this ticket.");
    expect(packet).toContain("The tests:");
    expect(packet).not.toContain("The change:");
  });

  it("points the final review at what tests cannot show once the tests were reviewed", () => {
    const packet = reviewPacket({ ...input, testsReviewed: true });
    expect(packet).toContain("The tests were reviewed against the person's request");
    expect(packet).toContain("did the change pass the tests honestly");
    expect(packet).toContain(
      "missing evidence that normal transitions remain usable requires a changes finding",
    );
    expect(reviewPacket(input)).not.toContain("The tests were reviewed");
  });

  it("asks the test reviewer whether each part of the request is tested", () => {
    for (const prompt of [TEST_REVIEW_PROMPT, AUTO_REVIEW_PROMPT]) {
      expect(prompt).toContain("Independently identify existing workflows affected by the change");
      expect(prompt).toContain('Missing affected-workflow evidence requires a "changes" finding');
      expect(prompt).toContain("green checks or earlier test approval do not waive it");
    }
    expect(TEST_REVIEW_PROMPT).toContain("The developer has written only the tests");
    expect(TEST_REVIEW_PROMPT).toContain('each part of the goal\'s "Done when"');
    expect(TEST_REVIEW_PROMPT).toContain("could pass without the behaviour");
    expect(TEST_REVIEW_PROMPT).toContain(
      "Tests protecting existing behavior affected by the change are valid and may be required",
    );
    expect(TEST_REVIEW_PROMPT).toContain("a test imposes unrelated behavior");
  });

  it("uses the test reviewer's prompt for a tests-only review", async () => {
    const fake = fakeRuntime("answer", fenced({ verdict: "pass", summary: "Covers it." }));
    await consultReviewer({ ...input, focus: "tests" }, { runtime: fake.runtime });
    expect(fake.spawns[0]?.options?.systemPrompt).toBe(TEST_REVIEW_PROMPT);
  });
});

describe("consultReviewer", () => {
  it("spawns a read-only reviewer with the given harness, model and effort", async () => {
    const fake = fakeRuntime("answer", fenced({ verdict: "changes", findings: "Two menus." }));
    const result = await consultReviewer(input, {
      runtime: fake.runtime,
      command: "codex",
      model: "gpt-x",
      thinking: "medium",
    });

    expect(result).toEqual({ verdict: "changes", findings: "Two menus." });
    const [spawn] = fake.spawns;
    expect(spawn!.cwd).toBe(input.worktreePath);
    expect(spawn!.prompt).toBe(reviewPacket(input));
    expect(spawn!.options).toMatchObject({
      readOnly: true,
      tools: READ_ONLY_TOOLS,
      systemPrompt: AUTO_REVIEW_PROMPT,
      thinking: "medium",
      command: "codex",
      model: "gpt-x",
    });
  });

  it("says the reviewer timed out when it never answers in time", async () => {
    const fake = fakeRuntime("hang");
    expect(await consultReviewer(input, { runtime: fake.runtime, timeoutMs: 1000 })).toEqual({
      verdict: "none",
      reason: "the reviewer timed out after 1s",
    });
  });

  it("says the reviewer exited with an error, with its stderr", async () => {
    const fake = fakeRuntime("fail");
    expect(await consultReviewer(input, { runtime: fake.runtime })).toEqual({
      verdict: "none",
      reason: "the reviewer exited with code 1: API Error: 529 overloaded",
    });
  });

  it("says why an answer it could not read was unusable", async () => {
    const reasonFor = async (text: string) => {
      const verdict = await consultReviewer(input, {
        runtime: fakeRuntime("answer", text).runtime,
      });
      return verdict?.verdict === "none" ? verdict.reason : null;
    };
    expect(await reasonFor("")).toBe("the reviewer returned an empty answer");
    expect(await reasonFor("Looks fine to me.")).toBe(
      'the answer had no JSON verdict (it ended: "Looks fine to me.")',
    );
    expect(await reasonFor(fenced({ verdict: "maybe" }))).toBe(
      'the verdict was "maybe", not "pass" or "changes"',
    );
    expect(await reasonFor(fenced({ verdict: "changes", findings: "x".repeat(3001) }))).toBe(
      "the findings ran to 3001 characters, over the 3000 limit",
    );
  });
});
