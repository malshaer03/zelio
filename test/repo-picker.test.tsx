import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { listFolder, resolveBoardRoot } from "../src/repo/locate.js";
import { chooseBoardRoot } from "../src/setup/board-root.js";
import { jumpTarget, pickRepo, type PickRepoOptions, type Row } from "../src/setup/repo-picker.js";

const DOWN = "\u001B[B";
const RIGHT = "\u001B[C";
const ENTER = "\r";
const BACKSPACE = "\u007F";
const ESCAPE = "\u001B";
const WAIT = { timeout: 15_000 };

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "zelio",
  GIT_AUTHOR_EMAIL: "zelio@example.invalid",
  GIT_COMMITTER_NAME: "zelio",
  GIT_COMMITTER_EMAIL: "zelio@example.invalid",
};

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "zelio-picker-")));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { env: GIT_ENV, stdio: "ignore" });
}

/** A repo at `path`, with one commit unless `empty`. */
function repo(path: string, { empty = false, branch = "main" } = {}): string {
  mkdirSync(path, { recursive: true });
  git(path, "init", "--quiet", "-b", branch);
  if (!empty) git(path, "commit", "--quiet", "--allow-empty", "-m", "init");
  return path;
}

function plain(text: string): string {
  // oxlint-disable-next-line no-control-regex
  return text.replace(/\u001B\[[0-9;?]*[A-Za-z]/g, "");
}

function fakeIo() {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => undefined,
    ref: () => undefined,
    unref: () => undefined,
  });
  const stdout = Object.assign(new PassThrough(), { isTTY: false, columns: 400, rows: 40 });
  const chunks: string[] = [];
  stdout.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
  return {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    output: () => plain(chunks.join("")),
  };
}

/**
 * The gate as the CLI calls it, with the real Ink picker on a fake terminal.
 * Each key is sent once the screen has shown its `waitFor` text `times` times.
 */
async function runGate(cwd: string, steps: Array<[waitFor: string, key: string, times?: number]>) {
  const io = fakeIo();
  const pick = (options: PickRepoOptions) =>
    pickRepo({ ...options, stdin: io.stdin, stdout: io.stdout, interactive: true });
  const result = chooseBoardRoot({ cwd, isTTY: true, pick });
  for (const [waitFor, key, times = 1] of steps) {
    await vi.waitFor(() => {
      expect(io.output().split(waitFor).length - 1).toBeGreaterThanOrEqual(times);
      expect((io.stdin as unknown as PassThrough).listenerCount("readable")).toBeGreaterThan(0);
    }, WAIT);
    // Ink reads the screen it last painted; let a pending repaint land first.
    await new Promise((resolve) => setTimeout(resolve, 30));
    (io.stdin as unknown as PassThrough).write(key);
  }
  return { result: await result, output: io.output };
}

describe("resolveBoardRoot", () => {
  it("opens the repo root from a subfolder, without asking", () => {
    const root = repo(join(tmp(), "app"));
    mkdirSync(join(root, "src", "deep"), { recursive: true });
    expect(resolveBoardRoot(join(root, "src", "deep"))).toEqual({ kind: "repo", root });
  });

  it("reports no repo when none is at or above the folder", () => {
    const dir = tmp();
    expect(resolveBoardRoot(dir)).toEqual({ kind: "none", dir });
  });

  it("does not trust a repo that holds other repos", () => {
    const parent = repo(tmp(), { empty: true });
    repo(join(parent, "zelio"));
    repo(join(parent, "group", "api"));
    const found = resolveBoardRoot(parent);
    expect(found.kind).toBe("nested");
    if (found.kind !== "nested") return;
    expect(found.root).toBe(parent);
    expect(found.nested.map((entry) => entry.name).toSorted()).toEqual(["api", "zelio"]);
  });

  it("trusts a repo whose nested repos are its submodules, or that already has a board", () => {
    const parent = repo(tmp());
    repo(join(parent, "libs", "core"));
    writeFileSync(join(parent, ".gitmodules"), '[submodule "core"]\n\tpath = libs/core\n');
    expect(resolveBoardRoot(parent)).toEqual({ kind: "repo", root: parent });

    const other = repo(tmp());
    repo(join(other, "inner"));
    mkdirSync(join(other, ".zelio"));
    expect(resolveBoardRoot(other)).toEqual({ kind: "repo", root: other });
  });
});

describe("listFolder", () => {
  it("marks repos with branch, history and repos inside; skips hidden and dependencies", () => {
    const dir = tmp();
    repo(join(dir, "api"), { branch: "dev" });
    repo(join(dir, "fresh"), { empty: true });
    repo(join(dir, "projects", "one"));
    mkdirSync(join(dir, "node_modules"));
    mkdirSync(join(dir, ".cache"));
    // A worktree's .git is a file; it still counts as a repo.
    mkdirSync(join(dir, "wt"));
    writeFileSync(join(dir, "wt", ".git"), "gitdir: /somewhere\n");

    const entries = listFolder(dir);
    expect(entries.map((entry) => entry.name)).toEqual(["api", "fresh", "projects", "wt"]);
    const by = Object.fromEntries(entries.map((entry) => [entry.name, entry]));
    expect(by.api).toMatchObject({ repo: true, branch: "dev", empty: false });
    expect(by.fresh).toMatchObject({ repo: true, empty: true });
    expect(by.projects).toMatchObject({ repo: false, reposInside: 1 });
    expect(by.wt).toMatchObject({ repo: true, empty: false });
  });
});

function rows(...names: string[]): Row[] {
  return names.map((name) => ({
    kind: "entry",
    entry: { name, path: `/x/${name}`, repo: false, branch: null, empty: false, reposInside: 0 },
  }));
}

describe("jumpTarget", () => {
  const list = rows("apps", "Beta", "bravo", "notes", "zelio", "zelio-cloud");

  it("lands on the first folder starting with a letter, ignoring case", () => {
    expect(jumpTarget(list, 4, "b")).toBe(1);
    expect(jumpTarget(list, 0, "Z")).toBe(4);
  });

  it("narrows with a longer prefix and cycles on a repeated letter", () => {
    expect(jumpTarget(list, 0, "br")).toBe(2);
    expect(jumpTarget(list, 4, "zelio-")).toBe(5);
    expect(jumpTarget(list, 1, "bb")).toBe(2);
    expect(jumpTarget(list, 2, "bb")).toBe(1);
  });

  it("finds nothing for a letter no folder starts with, and skips the parent's own row", () => {
    expect(jumpTarget(list, 0, "q")).toBeNull();
    expect(jumpTarget([{ kind: "self", path: "/x/use" }], 0, "u")).toBeNull();
  });
});

describe("chooseBoardRoot without a terminal", () => {
  it("stops with what to do when there is no repo", async () => {
    const dir = tmp();
    const result = await chooseBoardRoot({ cwd: dir, isTTY: false });
    expect(result).toEqual({ error: expect.stringContaining("pass --root <dir>") });
  });

  it("opens a repo with nested repos as before, with a warning", async () => {
    const parent = repo(tmp());
    repo(join(parent, "inner"));
    const warn = vi.fn();
    expect(await chooseBoardRoot({ cwd: parent, isTTY: false, warn })).toEqual({ root: parent });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("1 other repo is inside it"));
  });
});

describe("the repo picker, reached through the startup gate", () => {
  it("walks into a folder and opens the repo chosen with Enter", async () => {
    const dir = tmp();
    mkdirSync(join(dir, "notes"));
    const target = repo(join(dir, "projects", "site"));

    const { result, output } = await runGate(dir, [
      ["No git repository in", DOWN], // notes → projects
      ["▸ projects/", ENTER], // a plain folder: Enter goes in
      ["◆ site", ENTER], // a repo: Enter opens it
    ]);
    expect(result).toEqual({ root: target });
    expect(output()).toContain("Git repo detected:");
  });

  it("goes back up with Backspace, and quits with Esc", async () => {
    const dir = tmp();
    mkdirSync(join(dir, "a", "b"), { recursive: true });

    const { result, output } = await runGate(dir, [
      ["▸ a/", RIGHT], // → goes into a
      ["▸ b/", BACKSPACE], // back to the start folder, a focused
      ["▸ b/", ENTER], // Enter on the plain folder a goes in again
      ["▸ b/", ESCAPE, 2],
    ]);
    expect(result).toEqual({ error: "No repo chosen." });
    expect(output()).toContain("No repo chosen. Nothing started.");
  });

  it("asks which repo when a stray .git sits above several, and offers to delete it", async () => {
    const parent = repo(tmp(), { empty: true });
    const zelio = repo(join(parent, "zelio"));
    repo(join(parent, "landing"));

    const first = await runGate(parent, [
      ["2 other repos are inside it", DOWN],
      ["", ENTER],
    ]);
    expect(first.result).toEqual({ root: zelio });
    expect(first.output()).toContain("rm -rf");

    // The parent itself stays choosable, as the last row.
    const second = await runGate(parent, [
      ["Use ", DOWN],
      ["", DOWN],
      ["", ENTER],
    ]);
    expect(second.result).toEqual({ root: parent });
  });

  it("jumps to a folder by its first letter while navigating", async () => {
    const dir = tmp();
    mkdirSync(join(dir, "apps"));
    mkdirSync(join(dir, "beta"));
    const zelio = repo(join(dir, "zelio"));

    // A typed letter, not arrows, moves focus from apps to zelio. Cycling on a
    // repeated letter is timing-bound, so jumpTarget's own tests cover it.
    const { result } = await runGate(dir, [
      ["type to jump", "z"],
      ["◆ zelio", ENTER],
    ]);
    expect(result).toEqual({ root: zelio });
  });

  it("runs git init in the current folder after a yes", async () => {
    const dir = tmp();
    mkdirSync(join(dir, "empty-project"));

    const { result } = await runGate(join(dir, "empty-project"), [
      ["^G git init here", "\u0007"],
      ["Run git init in", "y"],
    ]);
    expect(result).toEqual({ root: join(dir, "empty-project") });
    expect(resolveBoardRoot(join(dir, "empty-project")).kind).toBe("repo");
  });
});
