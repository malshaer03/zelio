import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildCodeMap,
  importSpecifiers,
  resolveSpecifier,
  testsFor,
} from "../src/repo/code-map.js";
import {
  SEARCH_QUESTIONS,
  pathKeywords,
  searchKeywords,
  searchRepo,
} from "../src/orchestrator/retrieval.js";
import { researchComplete } from "../src/orchestrator/runtime.js";

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A committed git repo with these files; returns its root and a way to commit more. */
function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "zelio-code-search-"));
  made.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { env: GIT_ENV });
  const write = (more: Record<string, string>) => {
    for (const [path, text] of Object.entries(more)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };
  git("init", "-q", "-b", "main");
  write(files);
  return { root, write };
}

describe("the code map", () => {
  it("reads relative imports in every form a source file writes them", () => {
    const source = [
      'import { a } from "./a.js";',
      'import type { B } from "../types/b.js";',
      'export * from "./barrel.js";',
      'const lazy = await import("./lazy.js");',
      'import "./side-effect.js";',
      'const cjs = require("./cjs");',
      'import react from "react";',
    ].join("\n");
    expect(importSpecifiers(source).toSorted()).toEqual(
      [
        "../types/b.js",
        "./a.js",
        "./barrel.js",
        "./cjs",
        "./lazy.js",
        "./side-effect.js",
      ].toSorted(),
    );
  });

  it("resolves a .js specifier to the .ts file, and a folder to its index", () => {
    const tracked = new Set(["src/a.ts", "src/web/page.tsx", "src/lib/index.ts"]);
    expect(resolveSpecifier("src/b.ts", "./a.js", tracked)).toBe("src/a.ts");
    expect(resolveSpecifier("src/b.ts", "./web/page.js", tracked)).toBe("src/web/page.tsx");
    expect(resolveSpecifier("src/b.ts", "./lib", tracked)).toBe("src/lib/index.ts");
    expect(resolveSpecifier("src/b.ts", "./missing.js", tracked)).toBeNull();
  });

  it("pairs a source file with the tests that import it or are named after it", async () => {
    const { root } = repo({
      "src/digest.ts": "export const digest = 1;\n",
      "src/index.ts": 'export * from "./digest.js";\n',
      "test/digest.test.ts": 'import { digest } from "../src/index.js";\n',
      "test/send.test.ts": 'import { digest } from "../src/digest.js";\n',
    });
    const map = await buildCodeMap(root);
    expect(map.imports.get("src/index.ts")).toEqual(["src/digest.ts"]);
    expect(map.importedBy.get("src/digest.ts")?.toSorted()).toEqual(
      ["src/index.ts", "test/send.test.ts"].toSorted(),
    );
    // One by import, one by name through the barrel.
    expect(testsFor(map, "src/digest.ts")).toEqual(["test/digest.test.ts", "test/send.test.ts"]);
  });

  it("reads again only the files whose blob changed, and resolves against today's files", async () => {
    const { root, write } = repo({
      "src/a.ts": 'import { b } from "./b.js";\nexport const a = b;\n',
      "src/c.ts": "export const c = 1;\n",
    });
    const first = await buildCodeMap(root);
    // b.ts does not exist yet, so the import resolves to nothing.
    expect(first.imports.get("src/a.ts")).toEqual([]);

    write({ "src/b.ts": "export const b = 2;\n", "src/c.ts": 'import { a } from "./a.js";\n' });
    const second = await buildCodeMap(root, first);
    // a.ts was not read again — its specifiers are the same array — yet its
    // import now lands on the new file.
    expect(second.specifiers.get("src/a.ts")).toBe(first.specifiers.get("src/a.ts"));
    expect(second.imports.get("src/a.ts")).toEqual(["src/b.ts"]);
    // c.ts changed, so it was read again.
    expect(second.imports.get("src/c.ts")).toEqual(["src/a.ts"]);
    expect(second.head).not.toBe(first.head);
  });

  it("is empty outside a git repository instead of failing", async () => {
    const root = mkdtempSync(join(tmpdir(), "zelio-no-git-"));
    made.push(root);
    const map = await buildCodeMap(root);
    expect(map.blobs.size).toBe(0);
    expect(map.head).toBeNull();
  });
});

describe("choosing what to search for", () => {
  it("keeps identifiers and paths whole, splits them too, and drops filler words", () => {
    const keywords = searchKeywords(
      "(new task) make planTurn skip the intake when src/server/app.ts has no linked repos",
    );
    expect(keywords).toContain("planturn");
    expect(keywords).toContain("app");
    expect(keywords).toContain("intake");
    expect(keywords).toContain("repo");
    expect(keywords).not.toContain("make");
    expect(keywords).not.toContain("when");
    expect(keywords).not.toContain("task");
  });

  it("turns a phrase into a path keyword only when a tracked path contains it", () => {
    const paths = ["src/web/components/new-task.tsx", "src/run/diff.ts"];
    expect(pathKeywords("a lightning icon in the new task modal", paths)).toEqual(["new-task"]);
    expect(pathKeywords("a lightning icon in the plan modal", paths)).toEqual([]);
  });
});

describe("searching the repo for a task", () => {
  const files = {
    "src/web/new-task.tsx":
      "export function NewTask() {\n  // the lightning button skips planning\n  return <button onClick={skip}>Plan</button>;\n}\n",
    "src/web/ticket-panel.tsx":
      "export function TicketPanel() {\n  return <button onClick={open}>icon</button>;\n}\n",
    "src/web/column.tsx":
      "export function Column() {\n  return <button onClick={go}>icon</button>;\n}\n",
    "test/new-task.test.ts":
      'import { NewTask } from "../src/web/new-task.js";\nit("skips planning from the lightning button", () => NewTask());\n',
  };

  it("ranks the file with the rare word above files full of common ones, with its lines and tests", async () => {
    const { root } = repo(files);
    const map = await buildCodeMap(root);
    const [where, tests, related] = await searchRepo(
      "(new task) show a lightning icon beside the plan button in the new task modal",
      { root, map },
    );

    expect(where?.question).toBe(SEARCH_QUESTIONS.where);
    expect(where?.error).toBeNull();
    const ranked = [...(where?.answer.matchAll(/^- (\S+)/gm) ?? [])].map((match) => match[1]);
    expect(ranked[0]).toBe("src/web/new-task.tsx");
    expect(where?.answer).toContain(
      "src/web/new-task.tsx:2: // the lightning button skips planning",
    );
    expect(tests?.answer).toContain("test/new-task.test.ts (covers src/web/new-task.tsx)");
    expect(tests?.answer).toContain(
      'test/new-task.test.ts:2: it("skips planning from the lightning button"',
    );
    expect(related?.error).toBeNull();
    expect(researchComplete([where!, tests!, related!])).toBe(true);
  });

  it("says so when nothing matches well, which sends the draft back to read for itself", async () => {
    const { root } = repo(files);
    const map = await buildCodeMap(root);
    const findings = await searchRepo("(new task) translate the invoices into french", {
      root,
      map,
    });

    expect(findings[0]?.error).toMatch(/no file matching more than one keyword/);
    expect(researchComplete(findings)).toBe(false);
  });

  it("answers with an error finding, not a rejection, when there is nothing to search for", async () => {
    const { root } = repo(files);
    const map = await buildCodeMap(root);
    const findings = await searchRepo("(new task) do it", { root, map });
    expect(findings).toHaveLength(3);
    expect(
      findings.every((finding) => finding.error === "the description has no searchable words"),
    ).toBe(true);
  });
});
