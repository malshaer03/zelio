import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listProjects, saveProject } from "../src/repo/projects.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repo(parent: string, name: string): string {
  const root = join(parent, name);
  mkdirSync(root);
  execFileSync("git", ["init", "--quiet", root]);
  return root;
}

describe("project persistence", () => {
  it("saves selected local repositories, including unregistered folders, and reloads membership", () => {
    const home = mkdtempSync(join(tmpdir(), "zelio-projects-"));
    roots.push(home);
    const first = repo(home, "first");
    const second = repo(home, "second");
    const file = join(home, ".zelio", "projects.json");
    const created = saveProject({ name: "Website", repositories: [first, second] }, file);

    expect(listProjects(file)).toEqual([created]);
    expect(created.repositories.map((item) => item.root)).toEqual([
      realpathSync(first),
      realpathSync(second),
    ]);
  });

  it("does not alter saved membership when selection contains an invalid folder", () => {
    const home = mkdtempSync(join(tmpdir(), "zelio-projects-"));
    roots.push(home);
    const first = repo(home, "first");
    const file = join(home, ".zelio", "projects.json");
    const saved = saveProject({ name: "Website", repositories: [first] }, file);

    expect(() =>
      saveProject({ id: saved.id, name: "Changed", repositories: [join(home, "missing")] }, file),
    ).toThrow("Folder does not exist");
    expect(listProjects(file)).toEqual([saved]);
  });
});
