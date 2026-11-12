import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { MAX_INSTRUCTION_CHARS, readRepoInstructions } from "../src/repo/instructions.js";
import { buildRunSystemPrompt, emptyWorkflow, normaliseWorkflow } from "../src/run/workflow.js";

const made: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-instructions-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the repository's own instructions", () => {
  it("is empty when the repo documents nothing", () => {
    expect(readRepoInstructions(tempDir())).toEqual({ files: [], text: "" });
  });

  it("reads AGENTS.md, the file the harness already reads itself", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "AGENTS.md"), "Run `pnpm check` before handoff.\n");

    expect(readRepoInstructions(dir)).toEqual({
      files: ["AGENTS.md"],
      text: "### AGENTS.md\n\nRun `pnpm check` before handoff.",
    });
  });

  it("carries both files, AGENTS.md first, when a repo has both", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "AGENTS.md"), "agents rules");
    writeFileSync(join(dir, "CLAUDE.md"), "claude rules");

    const read = readRepoInstructions(dir);

    expect(read.files).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect(read.text.indexOf("agents rules")).toBeLessThan(read.text.indexOf("claude rules"));
  });

  it("leaves out a file the harness loads itself, and says it exists", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "AGENTS.md"), "agents body\n");
    writeFileSync(join(dir, "CLAUDE.md"), "claude body\n");

    const read = readRepoInstructions(dir, MAX_INSTRUCTION_CHARS, ["AGENTS.md"]);
    expect(read.files).toEqual(["CLAUDE.md"]);
    expect(read.text).not.toContain("agents body");
    expect(read.text).toContain("claude body");
    expect(read.loadedByHarness).toEqual(["AGENTS.md"]);

    // A file the harness would load but the repo does not have is not named.
    expect(readRepoInstructions(tempDir(), MAX_INSTRUCTION_CHARS, ["AGENTS.md"])).toEqual({
      files: [],
      text: "",
    });
  });

  it("treats an empty file as absent rather than adding an empty heading", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "AGENTS.md"), "   \n");
    writeFileSync(join(dir, "CLAUDE.md"), "claude rules");

    expect(readRepoInstructions(dir)).toEqual({
      files: ["CLAUDE.md"],
      text: "### CLAUDE.md\n\nclaude rules",
    });
  });

  it("truncates a long file on a line boundary and says so", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "AGENTS.md"), `${"a rule per line\n".repeat(400)}`);

    const read = readRepoInstructions(dir, 200);

    expect(read.files).toEqual(["AGENTS.md"]);
    expect(read.text).toContain("[truncated here:");
    expect(read.text).toContain("Read AGENTS.md in the repository for the rest.");
    expect(read.text.length).toBeLessThan(MAX_INSTRUCTION_CHARS);
    expect(read.text).not.toContain("\n\n\n");
  });
});

describe("the repository's rules reach the run first", () => {
  const workflow = normaliseWorkflow({
    checks: [{ label: "check", command: "pnpm check" }],
    notes: "board preference",
  });
  if (!workflow.ok) throw new Error("fixture workflow must be valid");

  it("puts the repo file before the workflow and keeps the board rules last", () => {
    const prompt = buildRunSystemPrompt("BASE PROMPT", "in_progress", workflow.workflow, {
      files: ["AGENTS.md"],
      text: "### AGENTS.md\n\nrun only what you touched",
    });

    const repo = prompt.indexOf("How this repository says to work");
    const notes = prompt.indexOf("board preference");
    const boardRules = prompt.indexOf("Board rules that this workflow cannot change");

    expect(repo).toBeGreaterThan(prompt.indexOf("BASE PROMPT"));
    expect(notes).toBeGreaterThan(repo);
    expect(boardRules).toBeGreaterThan(notes);
    expect(prompt).toContain(
      "Where it disagrees with the board rules at the end, the board rules win.",
    );
  });

  it("leaves the prompt untouched when the repo documents nothing", () => {
    const prompt = buildRunSystemPrompt("BASE PROMPT", "in_progress", emptyWorkflow(), {
      files: [],
      text: "",
    });

    expect(prompt).toBe("BASE PROMPT");
  });
});
